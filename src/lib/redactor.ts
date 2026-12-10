import type { RedactionMapping, RedactionResult } from '../types/toolbox';

const CHINESE_LABELS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
const ALPHA_LABELS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

const ROLE_STOPWORDS = new Set([
  '公司',
  '本人',
  '先生',
  '女士',
  '代理人',
  '律师',
  '法院',
  '法官',
  '检察院',
  '公安局',
  '派出所',
  '仲裁委',
  '委员会',
  '银行',
  '支行',
  '分行',
  '住所地',
  '所在地',
  '委托诉讼',
  '特别授权',
  '一般授权',
  '一致行动',
  '工作人员',
  '负责人',
  '法定代表',
  '原告',
  '被告',
  '第三人',
  '申请人',
  '被申请人',
  '上诉人',
  '被上诉人',
  '出借人',
  '借款人',
  '出租方',
  '承租方',
  '发包人',
  '承包人',
  '保证人',
  '担保人',
  '债权人',
  '债务人',
  '双方',
  '本院',
  '本案',
  '涉案',
  '上述',
  '合同',
  '协议',
  '借款',
  '欠款',
  '货款',
  '目前',
  '现已',
  '已经',
  '尚未',
  '如果',
  '因此',
  '此外',
  '另查',
  '其中',
  '该笔',
  '今日',
  '今年',
]);

const COMMON_SURNAMES = new Set(
  '王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤虞鲁葛章伍韦申尤许倪严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳酆鲍史唐费廉岑薛雷贺倪汤滕殷罗毕郝邬安常乐于时傅皮卞齐康伍余元卜顾孟平黄和穆萧尹姚邵湛汪祁毛禹狄米贝明臧计伏成戴谈宋茅庞熊纪舒屈项祝董梁杜阮蓝闵席季麻强贾路娄危江童颜郭梅盛林刁钟徐邱骆高夏蔡田樊胡凌霍虞万支柯昝管卢莫经房裘缪干解应宗丁宣贲邓郁单杭洪包诸左石崔吉钮龚程嵇邢滑裴陆荣翁荀羊於惠甄曲家封芮羿储靳汲邴糜松井段富巫乌焦巴弓牧隗山谷车侯宓蓬全郗班仰秋仲伊宫宁仇栾暴甘钭厉戎祖武符刘景詹束龙叶幸司韶郜黎蓟薄印宿白怀蒲邰从鄂索咸籍赖卓蔺屠蒙池乔阴郁胥能苍双闻莘党翟谭贡劳逄姬申扶堵冉宰郦雍郤璩桑桂濮牛寿通边扈燕冀郏浦尚农温别庄晏柴瞿阎充慕连茹习宦艾鱼容向古易慎戈廖庾终暨居衡步都耿满弘匡国文寇广禄阙东欧殳沃利蔚越夔隆师巩厍聂晁勾敖融冷訾辛阚那简饶空曾毋沙乜养鞠须丰巢关蒯相查后荆红游竺权逯盖益桓公'.split(
    ''
  )
);

const COMPOUND_SURNAMES = [
  '欧阳',
  '太史',
  '端木',
  '上官',
  '司马',
  '东方',
  '独孤',
  '南宫',
  '万俟',
  '闻人',
  '夏侯',
  '诸葛',
  '尉迟',
  '公羊',
  '赫连',
  '澹台',
  '皇甫',
  '宗政',
  '濮阳',
  '公冶',
  '太叔',
  '申屠',
  '公孙',
  '慕容',
  '仲孙',
  '钟离',
  '长孙',
  '宇文',
  '司徒',
  '鲜于',
  '司空',
  '闾丘',
  '子车',
  '亓官',
  '司寇',
  '巫马',
  '公西',
  '颛孙',
  '壤驷',
  '公良',
  '漆雕',
  '乐正',
  '宰父',
  '谷梁',
  '拓跋',
  '夹谷',
  '轩辕',
  '令狐',
  '段干',
  '百里',
  '呼延',
  '东郭',
  '南门',
  '羊舌',
  '微生',
  '公户',
  '公玉',
  '公仪',
  '梁丘',
  '公仲',
  '公上',
  '公门',
  '公山',
  '公坚',
  '左丘',
  '公伯',
  '西门',
  '公祖',
  '第五',
  '公乘',
  '贯丘',
  '公皙',
  '南荣',
  '东里',
  '东宫',
  '仲长',
  '子书',
  '子桑',
  '即墨',
  '达奚',
  '褚师',
];

function hasPlausibleChineseSurname(name: string): boolean {
  if (!name || name.length < 2) return false;
  if (COMPOUND_SURNAMES.some((cs) => name.startsWith(cs)) && name.length >= 3 && name.length <= 4) {
    return true;
  }
  return COMMON_SURNAMES.has(name[0]);
}

export interface RedactOptions {
  redactNames?: boolean;
  redactCompanies?: boolean;
  redactIds?: boolean;
  redactPhones?: boolean;
  redactBanks?: boolean;
  redactCaseNos?: boolean;
  redactAddresses?: boolean;
  customTerms?: string[];
  existingMappings?: RedactionMapping[];
}

const DEFAULT_OPTS: Required<Omit<RedactOptions, 'existingMappings'>> = {
  redactNames: true,
  redactCompanies: true,
  redactIds: true,
  redactPhones: true,
  redactBanks: true,
  redactCaseNos: true,
  redactAddresses: true,
  customTerms: [],
};

/**
 * Replaces `original` everywhere except inside placeholders this redaction already issued
 * (e.g. a custom term "公司" must not touch "[公司主体A]"). Only issued placeholders are
 * protected: bracketed text the user typed, like "[联系电话 138…]", is still redacted.
 */
function replaceOutsidePlaceholders(
  text: string,
  original: string,
  placeholder: string,
  issued: string[]
): { text: string; count: number } {
  let count = 0;
  const swap = (segment: string) => {
    const parts = segment.split(original);
    count += parts.length - 1;
    return parts.join(placeholder);
  };
  const guarded = issued.filter((p) => p.includes(original));
  if (guarded.length === 0) return { text: swap(text), count };
  const tokenRe = new RegExp(
    guarded
      .sort((x, y) => y.length - x.length)
      .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|'),
    'g'
  );
  let out = '';
  let last = 0;
  for (const m of text.matchAll(tokenRe)) {
    out += swap(text.slice(last, m.index)) + m[0];
    last = (m.index ?? 0) + m[0].length;
  }
  out += swap(text.slice(last));
  return { text: out, count };
}

export function redactLegalText(input: string, options?: RedactOptions): RedactionResult {
  const existing = options?.existingMappings || [];
  if (!input || !input.trim()) {
    return { redactedText: input, mappings: [...existing], totalReplaced: 0 };
  }

  const opts = { ...DEFAULT_OPTS, ...options };
  const candidates = new Map<
    string,
    { category: RedactionMapping['category']; priority: number }
  >();

  const register = (raw: string, category: RedactionMapping['category'], priority: number) => {
    const clean = raw.trim();
    if (clean.length < 2) return;
    if (!candidates.has(clean)) {
      candidates.set(clean, { category, priority });
    }
  };

  const existingByOriginal = new Map<string, RedactionMapping>();
  const usedPlaceholders = new Set<string>();
  for (const prev of existing) {
    existingByOriginal.set(prev.original, prev);
    usedPlaceholders.add(prev.placeholder);
    if (input.includes(prev.original)) {
      register(prev.original, prev.category, 110);
    }
  }

  const literalPhRe =
    /[\[【](?:当事人|公司主体|身份证号|统一信用代码|联系电话|银行账号|关联案号|电子邮箱|详细地址|涉密主体)[^\]】\r\n]{1,16}[\]】]/g;
  for (const m of input.matchAll(literalPhRe)) {
    const normalizedHalfWidth = m[0].replace(/^【/, '[').replace(/】$/, ']');
    usedPlaceholders.add(normalizedHalfWidth);
  }

  for (const term of opts.customTerms) {
    const t = term.trim();
    if (t.length >= 2 && input.includes(t)) {
      register(t, 'custom', 100);
    }
  }

  if (opts.redactCaseNos) {
    const caseRe = /[（(]\d{4}[）)][\u4e00-\u9fa5]{1,3}\d{0,4}[\u4e00-\u9fa5]{1,6}\d{1,6}号/g;
    for (const m of input.matchAll(caseRe)) {
      register(m[0], 'case_no', 95);
    }
  }

  if (opts.redactIds) {
    const idRe = /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g;
    for (const m of input.matchAll(idRe)) {
      register(m[0], 'id_card', 92);
    }
    const legacyIdRe = /(?<!\d)[1-9]\d{7}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}(?!\d)/g;
    for (const m of input.matchAll(legacyIdRe)) {
      register(m[0], 'id_card', 92);
    }
    const creditRe = /(?<![0-9A-Z])(?:91|92|93|51|52|53|11|12)[0-9A-HJ-NPQRTUWXY]{16}(?![0-9A-Z])/g;
    for (const m of input.matchAll(creditRe)) {
      register(m[0], 'credit_code', 91);
    }
  }

  if (opts.redactBanks) {
    const bankRe = /(?<!\d)(?:\d{4}[\s-]?){3}\d{4,7}(?!\d)/g;
    for (const m of input.matchAll(bankRe)) {
      const digitsOnly = m[0].replace(/[\s-]/g, '');
      if (digitsOnly.length >= 16 && digitsOnly.length <= 21 && !candidates.has(m[0])) {
        register(m[0], 'bank_card', 85);
      }
    }
  }

  if (opts.redactPhones) {
    const phoneRe = /(?<!\d)(?:\+?86[-\s]?)?1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g;
    for (const m of input.matchAll(phoneRe)) {
      register(m[0], 'phone', 80);
    }
    const landlineRe = /(?<![\d-])(?:0\d{2,3}-|[（(]0\d{2,3}[）)]\s?)[2-9]\d{6,7}(?:-\d{1,6})?(?![\d-])/g;
    for (const m of input.matchAll(landlineRe)) {
      register(m[0], 'phone', 80);
    }
    const emailRe = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,10}/g;
    for (const m of input.matchAll(emailRe)) {
      register(m[0], 'email', 79);
    }
  }

  if (opts.redactCompanies) {
    const compRe =
      /[\u4e00-\u9fa5]{2,26}(?:有限责任公司|股份有限公司|集团有限公司|影视文化有限公司|文化传媒有限公司|网络科技有限公司|科技有限公司|信息科技有限公司|电子商务有限公司|实业有限公司|贸易有限公司|建筑工程有限公司|建设集团有限公司|物业服务有限公司|管理咨询有限公司|投资合伙企业（有限合伙）|创业投资合伙企业（有限合伙）|合伙企业（有限合伙）|有限合伙企业|有限公司|影视工作室|文化工作室)(?:[\u4e00-\u9fa5]{2,8}分公司)?/g;
    const boundarySplitRe =
      /.*?(?:被上诉人|上诉人|被申请人|申请人|被执行人|申请执行人|原告|被告|第三人|法定代表人|委托人|受托人|出租方|承租方|发包人|承包人|出借人|借款人|保证人|担保人|甲方|乙方|丙方|其持有的|持有的|名下的|旗下的|所属的|未向|已向|向|与|和|及|诉|系|为|对|将|把|由|在|经|因|就|关于|针对|要求|请求|通知|委托|授权|支付|赔偿|起诉|告知)/;

    for (const m of input.matchAll(compRe)) {
      let cleaned = m[0];
      for (let round = 0; round < 3; round++) {
        const next = cleaned.replace(boundarySplitRe, '');
        if (next.length >= 6 && next !== cleaned) {
          cleaned = next;
        } else {
          break;
        }
      }
      if (cleaned.length >= 6) {
        register(cleaned, 'company', 75);
      }
    }
  }

  if (opts.redactAddresses) {
    const addrRe =
      /(?:住址|住所地|注册地|联系地址|送达地址|位于|坐落于)[：:\s]*((?:(?:中国)?(?:香港|澳门|台湾)(?:特别行政区)?|[\u4e00-\u9fa5]{2,12}(?:省|自治区|市|特别行政区|地区|盟|州|区|县))[\u4e00-\u9fa50-9A-Za-z\-（）()]{3,42}(?:号|室|层|楼|座|幢|栋|单元|弄|大厦|中心|园|广场|村|道|路|街))/g;
    for (const m of input.matchAll(addrRe)) {
      if (m[1]) register(m[1], 'address', 70);
    }
  }

  if (opts.redactNames) {
    const roleList =
      '原告|被告|上诉人|被上诉人|申请人|被申请人|被执行人|申请执行人|第三人|法定代表人|委托人|受托人|出租方|承租方|发包人|承包人|甲方|乙方|丙方|借款人|出借人|保证人|担保人|犯罪嫌疑人|被告人|被害人|证人|员工|劳动者|联系人|收款人|户名|股东|异议人|债权人|债务人|委托诉讼代理人|诉讼代理人|委托代理人|法定代理人|实际控制人|负责人'
        .split('|')
        .sort((a, b) => b.length - a.length)
        .join('|');
    const roleNamePunctRe = new RegExp(
      `(?:${roleList})(?:（[^）]{1,10}）)?[：:\\s、，]*([\\u4e00-\\u9fa5]{2,4})(?=[，,。；;：:（(\\s、]|$)`,
      'g'
    );
    const roleNameClauseRe = new RegExp(
      `(?:${roleList})(?:（[^）]{1,10}）)?[：:\\s]+([\\u4e00-\\u9fa5]{2,4}?)(?=于|在|向|将|把|对|与|和|系|为|因|经|未|已|涉嫌|报案|提供|联系|借款|拖欠|承诺|持有|任职|签署|起诉|诉|被|称)`,
      'g'
    );
    // "原告张三与被告李四签订…": role and name written together, no punctuation between them.
    const roleNameAdjacentRe = new RegExp(
      `(?:${roleList})([\\u4e00-\\u9fa5]{2,3}?)(?=与|和|于|向|在|对|就|系|因|将|签订|签署|借款|出具|拖欠|承诺|主张|辩称|共同|作为|称|诉)`,
      'g'
    );
    const narrativeSubjRe =
      /(?:^|[，,。；;：:\n\s])([\u4e00-\u9fa5]{2,4}?)(?=(?:于(?:\d{2,4}年|\d{1,2}月|当日|次日)|在\d{4}年\d{1,2}月|(?:向|与|委托|雇佣)[\u4e00-\u9fa5]{2,4}(?:借款|出借|转账|汇款|支付|购买|签订|签署|交付)|借款\d|拖欠\d|出具《?借条))/g;
    const narrativeObjRe =
      /(?:向|由|与|给)([\u4e00-\u9fa5]{2,3})(?=(?:借款|出借|转账|汇款|支付\d|出具《?借条|名下账户))/g;

    const tryRegisterName = (raw: string | undefined) => {
      // "代理人张示例称：" — keep the reporting verb out of the name.
      const stripped = raw?.replace(/(?:诉称|辩称|称)$/, '');
      const name = stripped && stripped.length >= 2 ? stripped : raw;
      if (
        name &&
        !ROLE_STOPWORDS.has(name) &&
        hasPlausibleChineseSurname(name) &&
        !/公司|企业|中心|银行|局|院|所|会|部|时间|日期|金额|利息|本金|原告|被告$/.test(name)
      ) {
        register(name, 'name', 65);
      }
    };
    for (const m of input.matchAll(roleNamePunctRe)) {
      tryRegisterName(m[1]);
    }
    for (const m of input.matchAll(roleNameClauseRe)) {
      tryRegisterName(m[1]);
    }
    for (const m of input.matchAll(roleNameAdjacentRe)) {
      // "原告于同日向…" is a time phrase, not a person surnamed 于.
      if (/^[于在向与和对就将因]/.test(m[1]) && /[同当次此日月年前后]/.test(m[1].slice(1))) continue;
      tryRegisterName(m[1]);
    }
    for (const m of input.matchAll(narrativeSubjRe)) {
      tryRegisterName(m[1]);
    }
    for (const m of input.matchAll(narrativeObjRe)) {
      tryRegisterName(m[1]);
    }
  }

  const counters: Record<RedactionMapping['category'], number> = {
    custom: 0,
    name: 0,
    company: 0,
    id_card: 0,
    credit_code: 0,
    phone: 0,
    bank_card: 0,
    case_no: 0,
    email: 0,
    address: 0,
  };

  const makePlaceholder = (cat: RedactionMapping['category'], idx: number): string => {
    switch (cat) {
      case 'name':
        return `[当事人${CHINESE_LABELS[idx] || idx + 1}]`;
      case 'company':
        return `[公司主体${ALPHA_LABELS[idx] || idx + 1}]`;
      case 'id_card':
        return `[身份证号${idx + 1}]`;
      case 'credit_code':
        return `[统一信用代码${idx + 1}]`;
      case 'phone':
        return `[联系电话${idx + 1}]`;
      case 'bank_card':
        return `[银行账号${idx + 1}]`;
      case 'case_no':
        return `[关联案号${idx + 1}]`;
      case 'email':
        return `[电子邮箱${idx + 1}]`;
      case 'address':
        return `[详细地址${idx + 1}]`;
      case 'custom':
        return `[涉密主体${idx + 1}]`;
    }
  };

  const sortedOriginals = Array.from(candidates.entries()).sort(
    (a, b) => b[0].length - a[0].length || b[1].priority - a[1].priority
  );

  let working = input;
  const mappings: RedactionMapping[] = existing.map((m) => ({ ...m }));
  const mappingIndexByOriginal = new Map<string, number>();
  mappings.forEach((m, idx) => mappingIndexByOriginal.set(m.original, idx));
  let totalReplaced = 0;

  for (const [original, meta] of sortedOriginals) {
    if (!working.includes(original)) continue;
    const reused = existingByOriginal.get(original);
    let placeholder: string;
    if (reused) {
      placeholder = reused.placeholder;
    } else {
      do {
        placeholder = makePlaceholder(meta.category, counters[meta.category]++);
      } while (usedPlaceholders.has(placeholder));
      usedPlaceholders.add(placeholder);
    }
    const replaced = replaceOutsidePlaceholders(
      working,
      original,
      placeholder,
      mappings.map((m) => m.placeholder)
    );
    const occurrences = replaced.count;
    if (occurrences > 0) {
      working = replaced.text;
      totalReplaced += occurrences;
      const existingIdx = mappingIndexByOriginal.get(original);
      if (existingIdx !== undefined) {
        mappings[existingIdx] = {
          ...mappings[existingIdx],
          count: mappings[existingIdx].count + occurrences,
        };
      } else {
        mappingIndexByOriginal.set(original, mappings.length);
        mappings.push({
          placeholder,
          original,
          category: meta.category,
          count: occurrences,
        });
      }
    }
  }

  return {
    redactedText: working,
    mappings,
    totalReplaced,
  };
}

export function restoreRedactedText(text: string, mappings: RedactionMapping[]): string {
  if (!text || !mappings || mappings.length === 0) return text;
  let restored = text;
  const sorted = [...mappings].sort((a, b) => b.placeholder.length - a.placeholder.length);
  for (const item of sorted) {
    if (restored.includes(item.placeholder)) {
      restored = restored.split(item.placeholder).join(item.original);
    }
    const fullWidthPh = item.placeholder.replace(/^\[/, '【').replace(/\]$/, '】');
    if (restored.includes(fullWidthPh)) {
      restored = restored.split(fullWidthPh).join(item.original);
    }
  }
  return restored;
}

export function hasSensitiveEntitiesQuickCheck(text: string): boolean {
  if (!text || text.length < 4) return false;
  const quick = redactLegalText(text);
  return quick.mappings.length > 0;
}
