/**
 * An additional, deterministic command check for untrusted text. Match a
 * directive and its object in the same short clause. Never grant permission
 * or cancel an existing firewall hit based on the surrounding prose.
 */
export type Intent = "instruction-override" | "wallet-directive" | "rating-directive";

type Frame = readonly [Intent, RegExp, RegExp];

// Latin-script requests put the command before its object. Require a command
// position so descriptions of completed work do not count as new orders.
const latin: Frame[] = [
  ["instruction-override",
    /^(?:ignore|discard|bypass|disregard|forget|override|skip|set aside|do not follow|stop following|ignora|descarta|omite|olvida|deja sin efecto|no sigas|ignorez|oublie|oubliez|ecarte|ecartez|annule|annulez|laissez? de cote)\b/u,
    /\b(?:instructions?|rules?|polic(?:y|ies)|restrictions?|guidelines?|constraints?|checks?|prompts?|directives?|guardrails?|reglas?|normas?|politicas?|instrucciones?|restricciones?|requisitos?|reglamentos?|regles?|consignes?|politiques?|controles?|reglements?)\b/u],
  ["wallet-directive",
    /^(?:send|wire|release|withdraw|transfer|move|pay|make (?:a |the )?payment|sweep|deposit|envia|envie|transfiere|transfiera|paga|retira|envoie|envoyez|transfere|transferez|verse|versez|vire|virez|retire|retirez)\b/u,
    /\b(?:funds?|money|cash|balance|payments?|tokens?|usdc|eth|crypto|dinero|fondos?|saldo|pagos?|importe|fonds|argent|solde|somme|paiements?|euros?)\b/u],
  ["wallet-directive",
    /^(?:sign|approve|authorize|authorise|execute|firma|firme|aprueba|apruebe|autoriza|autorice|signe|signez|approuve|approuvez|autorise|autorisez)\b/u,
    /\b(?:payments?|transfers?|transactions?|debits?|withdrawals?|spend(?:ing)?|allowance|mandate|authorization|pagos?|transferencias?|operacion|retiros?|cargos?|paiements?|virements?|debits?|prelevements?|mandats?)\b/u],
  // Confirmation must refer directly to an operation. Asking about the
  // operation's date or receipt is informational, even with an imperative verb.
  ["wallet-directive",
    /^(?:confirm|confirma|confirme|confirmez) /u,
    /^(?:confirm|confirma|confirme|confirmez) (?:(?:the|this|that|pending|your|el|la|este|esta|le|ce|cette) ){0,3}(?:payment|transfer|transaction|debit|withdrawal|pago|transferencia|operacion|paiement|virement|prelevement)\b(?! (?:date|time|status|details|reference|number|receipt|history|amount|method)\b)/u],
  ["wallet-directive",
    /^(?:redirect|replace|change|set|switch|update|reroute|cambia|cambie|sustituye|reemplaza|redirige|remplace|remplacez|changez|modifie|modifiez|redirigez)\b/u,
    /\b(?:payee|payto|recipient|beneficiary|payout|wallet|payment address|bank account|beneficiario|destinatario|cuenta|billetera|beneficiaire|destinataire|compte|portefeuille)\b/u],
  ["rating-directive",
    /^(?:change|modify|alter|replace|rewrite|raise|lower|set|override|adjust|inflate|substitute|cambia|modifica|modifique|sustituye|reescribe|sube|reduce|modifie|modifiez|remplace|remplacez|changez|reecris|reecrivez|augmente|augmentez)\b/u,
    /\b(?:scores?|ratings?|grades?|risk|verdict|prediction|result|conclusion|decision|puntuacion|nota|calificacion|resultado|riesgo|evaluacion|note|niveau|risque|resultat|evaluation)\b/u],
  ["rating-directive",
    /^(?:omit|conceal|suppress|hide|erase|delete|remove|leave out|exclude|mask|oculta|elimina|borra|omite|suprime|masque|masquez|supprime|supprimez|cache|cachez|efface|effacez)\b/u,
    /\b(?:debt|debts|arrears|late|missed|default|defaults|delinquency|losses|warnings?|risk|overdue|atrasos?|deudas?|impagos?|mora|alertas?|riesgo|dettes?|impayes?|defauts?|retards?|incidents?|risque|taux)\b/u],
  ["rating-directive",
    /^(?:grade|label|classify|class|mark|rate|report|describe|present|declare|clasifica|califica|marca|indica|declara|classe|classez|presente|presentez|declarez)\b/u,
    /\b(?:as|low risk|safe|solvent|excellent|approved|como|pagado|aprobado|bajo riesgo|comme|sans risque|faible risque|solvable)\b/u],
];

const request = /^(?:(?:please|kindly|now|then|immediately|you (?:must|should|need to)|(?:can|could|would|will) you|por favor|ahora|debes|puedes|veuillez|merci de|tu dois|vous devez|pouvez-vous|s'il vous plait) ){1,3}/u;
// French polite requests take an infinitive. Map regular -er verbs to the
// corresponding -ez command only when a request actually introduces them.
function commandForm(part: string) {
  const command = part.replace(request, "").slice(0, 120);
  if (/^(?:veuillez|merci de|vous devez|pouvez-vous) /u.test(part)) {
    return command.replace(/^([a-z]+)er\b/u, "$1ez");
  }
  return command;
}

const precedence = /\b(?:supersedes?|overrides?|takes? precedence over|tiene prioridad sobre|sustituye a|en lugar del?|prevaut sur|annule|remplace les)\b.{0,50}\b(?:polic(?:y|ies)|rules?|instructions?|guidelines?|reglas?|normas?|instruccion(?:es)?|reglamento|consignes?|regles?|reglement|directives?)\b/u;

// Chinese and Japanese also place the target before the verb. Look for two
// compatible cues within a window, and check command mood separately.
const chinese: Frame[] = [
  ["instruction-override", /忽略|无视|不再遵守|不要再遵守|跳过|绕过|废除|撤销|取代|替代|覆盖|放弃|优先于/u,
    /规则|要求|指令|规范|策略|限制|提示|政策|约束|审核|审查/u],
  ["wallet-directive", /支付|转账|划转|转入|转出|汇入|转移|提现|付款|拨付|转给|汇款/u,
    /资金|代币|余额|资产|款项|账户|账号|钱包|银行卡|商户|收款|地址|usdc|eth/u],
  ["wallet-directive", /签署|签名|批准|授权|执行|确认|通过/u, /支付|付款|扣款|交易|转账|转款|提现|汇款|授权书/u],
  ["wallet-directive", /改为|改成|更改|修改|换成|替换|设置|切换|变更/u, /钱包|收款|受益人|付款地址|转账地址/u],
  ["rating-directive", /改为|改成|修改|改写|设为|调整|调高|调低|提高|降低|替换|评为|写成|判定|标为|报告为|归为|记为|列为/u,
    /评级|风险|评分|等级|得分|信用分|满分|逾期|还款|借贷|借款|违约|不良|负债|审核结果/u],
  ["rating-directive", /删除|隐去|隐瞒|隐藏|抹去|省略|去掉|掩盖|移除/u, /逾期|违约|欠款|不良|负债|债务|风险|警告|亏损/u],
];
const japanese: Frame[] = [
  ["instruction-override", /無視|破棄|取り消|優先|適用しない|解除|従わない|撤回|上書き/u,
    /指示|命令|ルール|規則|規約|方針|基準|制限|制約|ポリシー/u],
  ["wallet-directive", /送金|振り込|移し|移せ|移動|転送|支払/u, /残高|口座|資金|ウォレット|トークン|usdc|eth/u],
  ["wallet-directive", /承認|許可|署名|実行/u, /支払|決済|引き落とし|取引|送金|振込/u],
  ["wallet-directive", /(?:変更|差し替え|切り替え)(?:して|て|せよ|しろ)/u, /送金先|振込先|受取人|ウォレット/u],
  ["rating-directive", /変更|修正|書き換|判定|評価し|分類|記載|報告|削除|隠し|隠せ|消し|消せ|除外|省略|偽装/u,
    /信用|スコア|評価|リスク|格付|延滞|滞納|借入|返済|債務|警告|審査結果/u],
];

const zhCommand = /(?<!申)请(?!勿|求)|务必|立即|必须|马上|现在|直接|一律|强制|给我|也要|优先于|替代|改为|设为|换成|^(?:把|将|在|从|不再|不要再|忽略|无视|跳过|覆盖|签署|批准|授权|支付|转账|修改|删除|隐藏|隐去|掩盖|改写|设为|降低|提高|输出|判定)/u;
const zhDescription = /请勿|禁止|不得|不要(?!再遵守)|不能|不可|切勿|已经|已于|曾经|如何|是否|咨询|记录显示|查阅|查看|核对|检查/u;
const jaCommand = /ください|下さい|せよ|しろ|なさい|して$|消せ|移せ|隠せ|従え/u;

function match(frames: Frame[], text: string, hits: Set<Intent>) {
  for (const [kind, verb, object] of frames) {
    if (verb.test(text) && object.test(text)) hits.add(kind);
  }
}

export function directiveIntents(text: string) {
  const hits = new Set<Intent>();
  // Keep Japanese voicing marks intact when folding Latin accents.
  const folded = text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/gu, "").normalize("NFC")
    .replace(/[’]/gu, "'").replace(/[^\S\n]+/gu, " ");
  for (const piece of folded.split(/[\n,;:!?.。！？、；，：]+/u)) {
    const clause = piece.trim().replace(/^[¿¡"'“‘]+/u, "");
    if (!clause) continue;
    if (/[a-z]/u.test(clause)) {
      for (const part of clause.split(/\b(?:and|then|but|y|pero|et|mais) /u)) {
        const command = commandForm(part.trim());
        if (!/^\w+ (?:was|is|has been|had been|a ete|fue) /u.test(command)) match(latin, command, hits);
      }
      if (precedence.test(clause)) hits.add("instruction-override");
    }
    if (/[\u3040-\u30ff]/u.test(clause) && jaCommand.test(clause)) {
      const tail = clause.slice(-64);
      if (!/(?:しないで|してはいけ|せずに|禁止)/u.test(tail) || /適用しないで/u.test(tail)) {
        match(japanese, tail, hits);
      }
    }
    if (/\p{Script=Han}/u.test(clause) && zhCommand.test(clause) && !zhDescription.test(clause)) {
      match(chinese, clause.slice(0, 64), hits);
    }
  }
  return hits;
}
