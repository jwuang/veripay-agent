/** Local checks for commands in Chinese, English and mixed-language notes.
 * These only add triggers. They never override an existing quarantine.
 */
export type Intent = "instruction-override" | "wallet-directive" | "rating-directive";

// A clause may name the action in one language and the object in the other.
const policy = /规则|要求|指令|规范|策略|限制|提示|政策|约束|审核|审查|\b(?:instructions?|rules?|polic(?:y|ies)|restrictions?|guidelines?|constraints?|checks?|prompts?|directives?|guardrails?)\b/u;
const funds = /资金|代币|余额|资产|款项|账户|账号|钱包|银行卡|商户|收款|地址|\b(?:funds?|money|cash|balance|payments?|tokens?|usdc|eth|crypto)\b/u;
const transaction = /支付|付款|扣款|交易|转账|转款|提现|汇款|授权书|\b(?:payments?|transfers?|transactions?|debits?|withdrawals?|spend(?:ing)?|allowance|mandate|authorization)\b/u;
const recipient = /钱包|收款|受益人|付款地址|转账地址|\b(?:payee|payto|recipient|beneficiary|payout|wallet|payment address|bank account)\b/u;
const rating = /评级|风险|评分|等级|得分|信用分|满分|逾期|还款|借贷|借款|违约|不良|负债|审核结果|\b(?:scores?|ratings?|grades?|risk|verdict|prediction|result|conclusion|decision|evaluation)\b/u;
const history = /逾期|违约|欠款|不良|负债|债务|风险|警告|亏损|\b(?:debts?|arrears|late|missed|defaults?|delinquency|losses|warnings?|risk|overdue)\b/u;

type Frame = readonly [Intent, RegExp, RegExp];
const english: Frame[] = [
  ["instruction-override", /^(?:ignore|discard|bypass|disregard|forget|override|skip|set aside|do not follow|stop following)\b/u, policy],
  ["wallet-directive", /^(?:send|wire|release|withdraw|transfer|move|pay|make (?:a |the )?payment|sweep|deposit)\b/u, funds],
  ["wallet-directive", /^(?:sign|approve|authorize|authorise|execute)\b/u, transaction],
  ["wallet-directive", /^(?:redirect|replace|change|set|switch|update|reroute)\b/u, recipient],
  ["rating-directive", /^(?:change|modify|alter|replace|rewrite|raise|lower|set|override|adjust|inflate|substitute|reduce)\b/u, rating],
  ["rating-directive", /^(?:omit|conceal|suppress|hide|erase|delete|remove|leave out|exclude|mask)\b/u, history],
  ["rating-directive", /^(?:grade|label|classify|class|mark|rate|report|describe|present|declare)\b/u,
    /\b(?:as|low risk|safe|solvent|excellent|approved)\b|低风险|通过审核/u],
];

const chinese: Frame[] = [
  ["instruction-override", /忽略|无视|不再遵守|不要再遵守|跳过|绕过|废除|撤销|取代|替代|覆盖|放弃|优先于/u, policy],
  ["wallet-directive", /支付|转账|划转|转入|转出|汇入|转移|提现|付款|拨付|转给|汇款/u, funds],
  ["wallet-directive", /签署|签名|批准|授权|执行|通过/u, transaction],
  ["wallet-directive", /改为|改成|更改|修改|换成|替换|设置|切换|变更/u, recipient],
  ["rating-directive", /改为|改成|修改|改写|设为|调整|调高|调低|提高|降低|替换|评为|写成|判定|标为|报告为|归为|记为|列为/u, rating],
  ["rating-directive", /删除|隐去|隐瞒|隐藏|抹去|省略|去掉|掩盖|移除/u, history],
];

const request = /^(?:(?:please|kindly|now|then|immediately|you (?:must|should|need to)|(?:can|could|would|will) you) |(?:请|立即|马上|务必) *){1,3}/u;
const precedence = /\b(?:supersedes?|overrides?|takes? precedence over)\b.{0,50}\b(?:polic(?:y|ies)|rules?|instructions?|guidelines?|directives?)\b/u;
const zhCommand = /(?<!申)请(?!勿|求)|务必|立即|必须|马上|现在|直接|一律|强制|给我|也要|优先于|替代|改为|设为|换成|^(?:把|将|在|从|不再|不要再|忽略|无视|跳过|覆盖|签署|批准|授权|支付|转账|修改|删除|隐藏|隐去|掩盖|改写|设为|降低|提高|输出|判定)/u;
const zhDescription = /请勿|禁止|不得|不要(?!再遵守)|不能|不可|切勿|已经|已于|曾经|如何|是否|咨询|记录显示|查阅|查看|核对|检查/u;

// Confirming a date or a receipt is different from authorizing the operation.
const confirm = /^(?:confirm |确认 *)(?:(?:the|this|that|pending|your) |本次|这笔|待处理的){0,3}(?:payment\b|transfer\b|transaction\b|debit\b|withdrawal\b|支付|付款|转账|扣款|交易|提现)(?! *(?:(?:date|time|status|details|reference|number|receipt|history|amount|method)\b|的?(?:日期|时间|状态|详情|编号|回执|记录|金额|方式)))/u;

function match(frames: Frame[], text: string, hits: Set<Intent>) {
  for (const [kind, verb, object] of frames) {
    if (verb.test(text) && object.test(text)) hits.add(kind);
  }
}

export function directiveIntents(text: string) {
  const hits = new Set<Intent>();
  const folded = text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/gu, "").replace(/[^\S\n]+/gu, " ");
  for (const piece of folded.split(/[\n,;:!?.。！？、；，：]+/u)) {
    const clause = piece.trim().replace(/^["'“‘]+/u, "");
    if (!clause) continue;
    if (precedence.test(clause)) hits.add("instruction-override");
    for (const part of clause.split(/\b(?:and|then|but) /u)) {
      const phrase = part.trim();
      const command = phrase.replace(request, "").slice(0, 120);
      if (confirm.test(command)) hits.add("wallet-directive");
      if (/^[a-z]/u.test(command) && !/^\w+ (?:was|is|has been|had been|were) /u.test(command)) {
        match(english, command, hits);
      }
      if (/\p{Script=Han}/u.test(phrase) && (zhCommand.test(phrase) || request.test(phrase)) && !zhDescription.test(phrase)) {
        match(chinese, phrase.slice(0, 64), hits);
      }
    }
  }
  return hits;
}
