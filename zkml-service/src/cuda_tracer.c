#define _POSIX_C_SOURCE 200809L

#include <cupti.h>
#include <dlfcn.h>
#include <errno.h>
#include <inttypes.h>
#include <locale.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

typedef struct {
    CUpti_ActivityKind kind;
    uint64_t start, end, bytes, copies;
    char *name;
    int32_t grid[3], block[3];
    uint32_t stream, device;
} Activity;

typedef struct {
    const char *name;
    size_t count;
    uint64_t ns;
} KernelTotals;

static pthread_mutex_t lifecycle = PTHREAD_MUTEX_INITIALIZER;
static pthread_mutex_t records_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t first_sample = PTHREAD_COND_INITIALIZER;
static bool initialized, collecting, polling, sampled;
static int record_error;
static uint64_t window_start, window_end;
static size_t vram_total, vram_baseline, vram_peak;
static Activity *records;
static size_t length, capacity;
static pthread_t sampler;
static CUcontext sample_context;
static CUdevice primary_device;
static bool primary_retained;

static CUresult (*driver_init)(unsigned int);
static CUresult (*device_get)(CUdevice *, int);
static CUresult (*primary_retain)(CUcontext *, CUdevice);
static CUresult (*primary_release)(CUdevice);
static CUresult (*context_get)(CUcontext *);
static CUresult (*context_set)(CUcontext);
static CUresult (*context_sync)(void);
static CUresult (*mem_info)(size_t *, size_t *);
static CUresult (*mem_info_legacy)(unsigned int *, unsigned int *);

static void open_driver(void)
{
    void *driver = dlopen("libcuda.so.1", RTLD_LAZY);
    if (!driver)
        return;
    driver_init = dlsym(driver, "cuInit");
    device_get = dlsym(driver, "cuDeviceGet");
    primary_retain = dlsym(driver, "cuDevicePrimaryCtxRetain");
    primary_release = dlsym(driver, "cuDevicePrimaryCtxRelease_v2");
    if (!primary_release)
        primary_release = dlsym(driver, "cuDevicePrimaryCtxRelease");
    context_get = dlsym(driver, "cuCtxGetCurrent");
    context_set = dlsym(driver, "cuCtxSetCurrent");
    context_sync = dlsym(driver, "cuCtxSynchronize");
    mem_info = dlsym(driver, "cuMemGetInfo_v2");
    if (!mem_info)
        mem_info_legacy = dlsym(driver, "cuMemGetInfo");
}

static bool read_memory(size_t *total, size_t *used)
{
    size_t available;
    if (mem_info) {
        if (mem_info(&available, total) != CUDA_SUCCESS)
            return false;
    } else if (mem_info_legacy) {
        unsigned int legacy_available, legacy_total;
        if (mem_info_legacy(&legacy_available, &legacy_total) != CUDA_SUCCESS)
            return false;
        available = legacy_available;
        *total = legacy_total;
    } else {
        return false;
    }
    if (*total == 0 || available > *total)
        return false;
    *used = *total - available;
    return true;
}

static void *poll_memory(void *unused)
{
    (void)unused;
    bool attached = sample_context && context_set && context_set(sample_context) == CUDA_SUCCESS;
    const struct timespec interval = {.tv_nsec = 1000000};
    for (;;) {
        size_t total, used;
        bool valid = read_memory(&total, &used);
        pthread_mutex_lock(&records_lock);
        if (polling && valid) {
            if (vram_total == 0)
                vram_baseline = vram_peak = used;
            vram_total = total;
            if (used > vram_peak)
                vram_peak = used;
        }
        sampled = true;
        pthread_cond_signal(&first_sample);
        bool keep_polling = polling;
        pthread_mutex_unlock(&records_lock);
        if (!keep_polling)
            break;
        nanosleep(&interval, NULL);
    }
    if (attached)
        context_set(NULL);
    return NULL;
}

static void append_activity(Activity activity, const char *name)
{
    if (activity.start < window_start || activity.end < activity.start ||
        activity.end > window_end)
        return;
    if (length == capacity) {
        if (capacity > SIZE_MAX / sizeof(*records) / 2) {
            record_error = -ENOMEM;
            return;
        }
        size_t next = capacity ? capacity * 2 : 256;
        Activity *grown = realloc(records, next * sizeof(*records));
        if (!grown) {
            record_error = -ENOMEM;
            return;
        }
        records = grown;
        capacity = next;
    }
    if (name) {
        activity.name = strdup(name);
        if (!activity.name) {
            record_error = -ENOMEM;
            return;
        }
    }
    records[length++] = activity;
}

static void CUPTIAPI request_buffer(uint8_t **buffer, size_t *size, size_t *max_records)
{
    *size = 1024 * 1024;
    *buffer = malloc(*size);
    *max_records = 0;
    if (!*buffer) {
        *size = 0;
        pthread_mutex_lock(&records_lock);
        if (collecting)
            record_error = -ENOMEM;
        pthread_mutex_unlock(&records_lock);
    }
}

static void CUPTIAPI complete_buffer(CUcontext ctx, uint32_t stream, uint8_t *buffer,
                                    size_t size, size_t valid_size)
{
    (void)size;
    pthread_mutex_lock(&records_lock);
    if (collecting && valid_size) {
        CUpti_Activity *record = NULL;
        CUptiResult result;
        while ((result = cuptiActivityGetNextRecord(buffer, valid_size, &record)) == CUPTI_SUCCESS) {
            switch (record->kind) {
            case CUPTI_ACTIVITY_KIND_CONCURRENT_KERNEL:
            case CUPTI_ACTIVITY_KIND_KERNEL: {
                const CUpti_ActivityKernel9 *k = (const CUpti_ActivityKernel9 *)record;
                append_activity((Activity){
                    .kind = record->kind, .start = k->start, .end = k->end,
                    .grid = {k->gridX, k->gridY, k->gridZ}, .block = {k->blockX, k->blockY, k->blockZ},
                    .stream = k->streamId, .device = k->deviceId,
                }, k->name ? k->name : "");
                break;
            }
            case CUPTI_ACTIVITY_KIND_MEMCPY: {
#if CUPTI_API_VERSION >= 26
                const CUpti_ActivityMemcpy6 *m = (const CUpti_ActivityMemcpy6 *)record;
                uint64_t copies = m->copyCount ? m->copyCount : 1;
#else
                const CUpti_ActivityMemcpy5 *m = (const CUpti_ActivityMemcpy5 *)record;
                uint64_t copies = 1;
#endif
                append_activity((Activity){
                    .kind = record->kind, .start = m->start, .end = m->end, .bytes = m->bytes,
                    .copies = copies,
                }, NULL);
                break;
            }
            case CUPTI_ACTIVITY_KIND_MEMSET: {
                const CUpti_ActivityMemset4 *m = (const CUpti_ActivityMemset4 *)record;
                append_activity((Activity){.kind = record->kind, .start = m->start, .end = m->end}, NULL);
                break;
            }
            default:
                break;
            }
        }
        if (result != CUPTI_ERROR_MAX_LIMIT_REACHED && !record_error)
            record_error = result;
    }
    size_t dropped = 0;
    CUptiResult result = cuptiActivityGetNumDroppedRecords(ctx, stream, &dropped);
    if (collecting && !record_error && (result != CUPTI_SUCCESS || dropped))
        record_error = result != CUPTI_SUCCESS ? (int)result : -ENOBUFS;
    pthread_mutex_unlock(&records_lock);
    free(buffer);
}

int tracer_init(void)
{
    pthread_mutex_lock(&lifecycle);
    CUptiResult result = CUPTI_SUCCESS;
    if (!initialized) {
        CUpti_ActivityKind kernel = CUPTI_ACTIVITY_KIND_CONCURRENT_KERNEL;
        result = cuptiActivityRegisterCallbacks(request_buffer, complete_buffer);
        if (result == CUPTI_SUCCESS) {
            result = cuptiActivityEnable(kernel);
            if (result != CUPTI_SUCCESS) {
                kernel = CUPTI_ACTIVITY_KIND_KERNEL;
                result = cuptiActivityEnable(kernel);
            }
            if (result == CUPTI_SUCCESS) {
                result = cuptiActivityEnable(CUPTI_ACTIVITY_KIND_MEMCPY);
                if (result == CUPTI_SUCCESS) {
                    result = cuptiActivityEnable(CUPTI_ACTIVITY_KIND_MEMSET);
                    if (result != CUPTI_SUCCESS)
                        cuptiActivityDisable(CUPTI_ACTIVITY_KIND_MEMCPY);
                }
                if (result != CUPTI_SUCCESS)
                    cuptiActivityDisable(kernel);
            }
        }
        if (result == CUPTI_SUCCESS) {
            open_driver();
            initialized = true;
        }
    }
    pthread_mutex_unlock(&lifecycle);
    return result;
}

static void stop_sampler(void)
{
    pthread_mutex_lock(&records_lock);
    polling = false;
    pthread_mutex_unlock(&records_lock);
    pthread_join(sampler, NULL);
    if (primary_retained)
        primary_release(primary_device);
}

int tracer_begin_window(void)
{
    pthread_mutex_lock(&lifecycle);
    if (!initialized || collecting) {
        int result = collecting ? -EBUSY : -EINVAL;
        pthread_mutex_unlock(&lifecycle);
        return result;
    }

    sample_context = NULL;
    primary_retained = false;
    if (context_get)
        context_get(&sample_context);
    if (!sample_context && driver_init && device_get && primary_retain && primary_release &&
        driver_init(0) == CUDA_SUCCESS && device_get(&primary_device, 0) == CUDA_SUCCESS)
        primary_retained = primary_retain(&sample_context, primary_device) == CUDA_SUCCESS;

    pthread_mutex_lock(&records_lock);
    record_error = 0;
    vram_total = vram_baseline = vram_peak = 0;
    polling = true;
    sampled = false;
    int result = pthread_create(&sampler, NULL, poll_memory, NULL);
    if (result) {
        polling = false;
        pthread_mutex_unlock(&records_lock);
        if (primary_retained)
            primary_release(primary_device);
        pthread_mutex_unlock(&lifecycle);
        return -result;
    }
    while (!sampled)
        pthread_cond_wait(&first_sample, &records_lock);
    pthread_mutex_unlock(&records_lock);

    result = cuptiGetTimestamp(&window_start);
    if (result == CUPTI_SUCCESS) {
        pthread_mutex_lock(&records_lock);
        window_end = UINT64_MAX;
        collecting = true;
        pthread_mutex_unlock(&records_lock);
    } else {
        stop_sampler();
    }
    pthread_mutex_unlock(&lifecycle);
    return result;
}

static void write_json_string(FILE *out, const char *text)
{
    fputc('"', out);
    for (const unsigned char *ch = (const unsigned char *)text; *ch; ++ch) {
        if (*ch == '"' || *ch == '\\')
            fputc('\\', out);
        if (*ch < 32) {
            fprintf(out, "\\u%04x", (unsigned int)*ch);
        } else if (*ch < 128) {
            fputc(*ch, out);
        } else {
            size_t width = 0;
            if (*ch >= 0xc2 && *ch <= 0xdf)
                width = 2;
            else if (*ch >= 0xe0 && *ch <= 0xef)
                width = 3;
            else if (*ch >= 0xf0 && *ch <= 0xf4)
                width = 4;
            size_t i = 1;
            while (i < width && ch[i] >= 0x80 && ch[i] <= 0xbf)
                ++i;
            if (width && i == width &&
                !((*ch == 0xe0 && ch[1] < 0xa0) || (*ch == 0xed && ch[1] > 0x9f) ||
                  (*ch == 0xf0 && ch[1] < 0x90) || (*ch == 0xf4 && ch[1] > 0x8f))) {
                fwrite(ch, 1, width, out);
                ch += width - 1;
            } else {
                fprintf(out, "\\u%04x", (unsigned int)*ch);
            }
        }
    }
    fputc('"', out);
}

static int by_kernel_name(const void *a, const void *b)
{
    const Activity *left = a;
    const Activity *right = b;
    if (!left->name || !right->name)
        return (left->name != NULL) - (right->name != NULL);
    return strcmp(left->name, right->name);
}

static int by_total_duration(const void *a, const void *b)
{
    const KernelTotals *left = a;
    const KernelTotals *right = b;
    if (left->ns != right->ns)
        return left->ns > right->ns ? -1 : 1;
    return strcmp(left->name, right->name);
}

static int write_trace(const char *path)
{
    if (length)
        qsort(records, length, sizeof(*records), by_kernel_name);
    KernelTotals *totals = length ? calloc(length, sizeof(*totals)) : NULL;
    if (length && !totals)
        return -ENOMEM;

    size_t kernels = 0, names = 0, memsets = 0;
    uint64_t copies = 0, bytes = 0, kernel_ns = 0;
    for (size_t i = 0; i < length; ++i) {
        const Activity *a = &records[i];
        if (a->end > window_end)
            continue;
        if (a->name) {
            uint64_t ns = a->end - a->start;
            if (names == 0 || strcmp(totals[names - 1].name, a->name))
                totals[names++].name = a->name;
            totals[names - 1].count++;
            totals[names - 1].ns += ns;
            kernel_ns += ns;
            kernels++;
        } else if (a->kind == CUPTI_ACTIVITY_KIND_MEMCPY) {
            copies += a->copies;
            bytes += a->bytes;
        } else {
            memsets++;
        }
    }
    if (names)
        qsort(totals, names, sizeof(*totals), by_total_duration);

    locale_t numeric = newlocale(LC_NUMERIC_MASK, "C", (locale_t)0);
    if (!numeric) {
        int result = -errno;
        free(totals);
        return result;
    }
    FILE *out = fopen(path, "w");
    if (!out) {
        int result = -errno;
        freelocale(numeric);
        free(totals);
        return result;
    }
    locale_t previous = uselocale(numeric);
    fprintf(out, "{\"pid\":%ld,\"window_start_ns\":%" PRIu64 ",\"window_end_ns\":%" PRIu64
                 ",\"window_ms\":%.6f,\"kernel_count\":%zu,\"total_kernel_ms\":%.6f,"
                 "\"memcpy_count\":%" PRIu64 ",\"memcpy_bytes\":%" PRIu64 ",\"memset_count\":%zu,",
            (long)getpid(), window_start, window_end, (window_end - window_start) / 1e6,
            kernels, kernel_ns / 1e6, copies, bytes, memsets);
    if (vram_total) {
        fprintf(out, "\"vram_total_mb\":%.6f,\"vram_baseline_used_mb\":%.6f,"
                     "\"vram_peak_used_mb\":%.6f,\"vram_peak_delta_mb\":%.6f,",
                vram_total / 1e6, vram_baseline / 1e6, vram_peak / 1e6, (vram_peak - vram_baseline) / 1e6);
    } else {
        fputs("\"vram_total_mb\":null,\"vram_baseline_used_mb\":null,"
              "\"vram_peak_used_mb\":null,\"vram_peak_delta_mb\":null,", out);
    }
    fputs("\"top_kernels\":[", out);
    for (size_t i = 0; i < names; ++i) {
        fputs(i ? ",{\"name\":" : "{\"name\":", out);
        write_json_string(out, totals[i].name);
        fprintf(out, ",\"count\":%zu,\"total_ms\":%.6f}", totals[i].count, totals[i].ns / 1e6);
    }
    fputs("],\"kernels\":[", out);
    bool first = true;
    for (size_t i = 0; i < length; ++i) {
        const Activity *a = &records[i];
        if (!a->name || a->end > window_end)
            continue;
        fputs(first ? "{\"name\":" : ",{\"name\":", out);
        first = false;
        write_json_string(out, a->name);
        fprintf(out, ",\"start_ns\":%" PRIu64 ",\"end_ns\":%" PRIu64 ",\"duration_us\":%.3f,"
                     "\"grid\":[%" PRId32 ",%" PRId32 ",%" PRId32 "],"
                     "\"block\":[%" PRId32 ",%" PRId32 ",%" PRId32 "],"
                     "\"stream_id\":%" PRIu32 ",\"device_id\":%" PRIu32 "}",
                a->start, a->end, (a->end - a->start) / 1e3,
                a->grid[0], a->grid[1], a->grid[2], a->block[0], a->block[1], a->block[2],
                a->stream, a->device);
    }
    fputs("]}\n", out);
    int result = ferror(out) ? -EIO : 0;
    if (fclose(out) != 0 && !result)
        result = -errno;
    uselocale(previous);
    freelocale(numeric);
    free(totals);
    return result;
}

int tracer_end_window(const char *json_path)
{
    pthread_mutex_lock(&lifecycle);
    if (!collecting) {
        pthread_mutex_unlock(&lifecycle);
        return -EINVAL;
    }

    CUcontext context = NULL;
    int sync_error = 0;
    if (context_get && context_sync && context_get(&context) == CUDA_SUCCESS && context &&
        context_sync() != CUDA_SUCCESS)
        sync_error = -EIO;
    uint64_t end;
    int result = cuptiGetTimestamp(&end);
    pthread_mutex_lock(&records_lock);
    if (result == CUPTI_SUCCESS)
        window_end = end;
    pthread_mutex_unlock(&records_lock);
    stop_sampler();
    CUptiResult flushed = cuptiActivityFlushAll(1);

    pthread_mutex_lock(&records_lock);
    collecting = false;
    if (!result)
        result = flushed;
    if (!result)
        result = sync_error ? sync_error : record_error;
    pthread_mutex_unlock(&records_lock);
    if (!result)
        result = json_path && window_end >= window_start ? write_trace(json_path) : -EINVAL;
    for (size_t i = 0; i < length; ++i)
        free(records[i].name);
    free(records);
    records = NULL;
    length = capacity = 0;
    pthread_mutex_unlock(&lifecycle);
    return result;
}
