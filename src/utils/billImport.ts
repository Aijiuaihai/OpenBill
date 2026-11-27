/**
 * 第三方账单导入解析工具（支持微信支付 .xlsx/.xls/.csv 与 支付宝 .csv/.xlsx/.xls）
 *
 * 微信表头：
 *  交易时间 | 交易类型 | 交易对方 | 商品 | 收/支 | 金额(元) | 支付方式 | 当前状态 | 交易单号 | 商户单号 | 备注
 *
 * 支付宝表头：
 *  交易时间 | 交易分类 | 交易对方 | 对方账号 | 商品说明 | 收/支 | 金额 | 收/付款方式 | 交易状态 | 交易订单号 | 商家订单号 | 备注
 */

import * as XLSX from "xlsx";
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES } from "../data/constants";
import type {
  Channel,
  Transaction,
  TransactionType,
} from "../types/transaction";

export type BillSource = "wechat" | "alipay";

export const BILL_SOURCE_LABELS: Record<BillSource, string> = {
  wechat: "微信账单",
  alipay: "支付宝账单",
};

export interface ParsedBillRawRow {
  /** 原始日期时间字符串 */
  rawTime: string;
  /** 微信为交易类型，支付宝为交易分类 */
  typeOrCategory: string;
  counterparty: string;
  product: string;
  /** "收入" | "支出" */
  direction: "收入" | "支出";
  amount: number;
  paymentMethod: string;
  status: string;
  orderNo: string;
}

export interface BillImportRow {
  /** 对应 TransactionDraft */
  date: string;
  type: TransactionType;
  amount: number;
  channel: Channel;
  category: string;
  note: string;
  /** 原始行，供预览展示 */
  raw: ParsedBillRawRow;
  /** 是否与现有账单重复 */
  isDuplicate: boolean;
  /** 是否跳过此行（用户可手动切换） */
  skipped: boolean;
  /** 跳过原因（状态异常或疑似重复等） */
  skipReason?: string;
}

// ─── 来源识别 ────────────────────────────────────────────────────────────────

function detectBillSource(meta: string[], headerNames: string[]): BillSource {
  if (
    headerNames.some(
      (name) =>
        name.includes("交易分类") ||
        name.includes("收/付款方式") ||
        name.includes("商品说明") ||
        name.includes("对方账号"),
    ) ||
    meta.some((line) => line.includes("支付宝"))
  ) {
    return "alipay";
  }

  return "wechat";
}

// ─── 渠道映射 ────────────────────────────────────────────────────────────────

function guessChannel(paymentMethod: string, source: BillSource): Channel {
  if (!paymentMethod || paymentMethod === "/") {
    return source === "alipay" ? "alipay" : "wechat";
  }
  if (paymentMethod.includes("信用卡")) return "credit_card";
  if (
    paymentMethod.includes("储蓄卡") ||
    paymentMethod.includes("银行卡") ||
    paymentMethod.includes("借记卡") ||
    paymentMethod.includes("银行")
  ) {
    return "debit_card";
  }
  if (paymentMethod.includes("零钱") || paymentMethod.includes("微信")) {
    return "wechat";
  }
  if (
    paymentMethod.includes("花呗") ||
    paymentMethod.includes("余额") ||
    paymentMethod.includes("支付宝") ||
    paymentMethod.includes("亲情卡") ||
    paymentMethod.includes("集分宝")
  ) {
    return "alipay";
  }
  if (paymentMethod.includes("现金")) return "cash";

  return source === "alipay" ? "alipay" : "wechat";
}

// ─── 分类推断 ─────────────────────────────────────────────────────────────────

const ALIPAY_CATEGORY_MAP: Record<string, string> = {
  餐饮美食: "餐饮",
  交通出行: "交通",
  爱车养车: "交通",
  日用百货: "购物",
  服饰装扮: "购物",
  数码电器: "购物",
  家居家装: "购物",
  美容美发: "购物",
  母婴亲子: "购物",
  运动户外: "购物",
  文化休闲: "娱乐",
  运动娱乐: "娱乐",
  教育培训: "学习",
  图书音像: "学习",
  医疗健康: "医疗",
  住房物业: "住房",
  充值缴费: "生活缴费",
  生活服务: "生活缴费",
  退款: "退款",
  工资薪酬: "工资",
  投资理财: "投资收益",
};

/**
 * 关键词 → 分类。越靠前优先级越高。
 * 注意将 "金融/还款" 放在 "美团" 之前，避免 "美团金融还款" 被误判为餐饮。
 */
const CATEGORY_RULES: Array<{ keywords: string[]; category: string }> = [
  {
    keywords: ["金融", "还款", "借呗", "花呗", "信用卡还款"],
    category: "其他支出",
  },
  {
    keywords: [
      "美团",
      "饿了么",
      "淘宝闪购",
      "麦当劳",
      "肯德基",
      "星巴克",
      "奈雪",
      "瑞幸",
      "luckin",
      "coffee",
      "咖啡",
      "食堂",
      "餐厅",
      "餐饮",
      "点餐",
      "外卖",
      "快餐",
      "寿司",
      "米饭",
      "盖饭",
      "盒饭",
      "面馆",
      "牛肉面",
      "拉面",
      "拌面",
      "小吃",
      "茶饮",
      "奶茶",
      "煲",
      "凉皮",
      "麻辣烫",
      "吉野家",
      "合兴",
      "麦叔",
    ],
    category: "餐饮",
  },
  {
    keywords: [
      "滴滴",
      "高德",
      "地铁",
      "公交",
      "出租",
      "火车",
      "高铁",
      "机票",
      "交通",
      "加油",
      "停车",
      "曹操",
      "嘀嗒",
      "一卡通",
      "互联互通卡",
    ],
    category: "交通",
  },
  {
    keywords: [
      "京东",
      "淘宝",
      "拼多多",
      "天猫",
      "小米",
      "购物",
      "超市",
      "商场",
      "便利店",
      "百货",
    ],
    category: "购物",
  },
  {
    keywords: [
      "爱奇艺",
      "优酷",
      "腾讯视频",
      "哔哩哔哩",
      "bilibili",
      "网游",
      "游戏",
      "月卡",
      "卡面主题",
      "娱乐",
      "电影",
      "ktv",
    ],
    category: "娱乐",
  },
  {
    keywords: ["课程", "学习", "教育", "书", "培训", "知乎", "得到"],
    category: "学习",
  },
  {
    keywords: ["药", "医院", "诊所", "医疗", "体检", "健康"],
    category: "医疗",
  },
  {
    keywords: ["房租", "物业", "租房", "住房"],
    category: "住房",
  },
  {
    keywords: ["网费", "电费", "水费", "燃气", "话费", "校园卡", "充值", "生活缴费"],
    category: "生活缴费",
  },
  { keywords: ["工资", "薪资"], category: "工资" },
  { keywords: ["奖金"], category: "奖金" },
  { keywords: ["退款", "退还"], category: "退款" },
];

function guessCategory(
  source: BillSource,
  typeOrCategory: string,
  counterparty: string,
  product: string,
  type: TransactionType,
): string {
  const validList = type === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;

  if (source === "alipay" && typeOrCategory) {
    const mapped = ALIPAY_CATEGORY_MAP[typeOrCategory];
    if (mapped && validList.includes(mapped)) {
      return mapped;
    }
  }

  const text = `${typeOrCategory} ${counterparty} ${product}`.toLowerCase();
  for (const rule of CATEGORY_RULES) {
    if (
      validList.includes(rule.category) &&
      rule.keywords.some((kw) => text.includes(kw.toLowerCase()))
    ) {
      return rule.category;
    }
  }
  return type === "income" ? "其他收入" : "其他支出";
}

// ─── 备注生成 ─────────────────────────────────────────────────────────────────

const GENERIC_PRODUCTS = new Set([
  "/",
  "销售商品",
  "订单付款",
  "先用后付",
  "先购后付",
  "转账备注:微信转账",
  "微信红包",
  "转账",
]);

function buildNote(
  typeOrCategory: string,
  counterparty: string,
  product: string,
  remark: string,
): string {
  const cleanProduct = product === "/" ? "" : product.trim();
  const cleanRemark = remark === "/" ? "" : remark.trim();

  let base: string;
  if (
    !cleanProduct ||
    GENERIC_PRODUCTS.has(cleanProduct) ||
    /^\d+$/.test(cleanProduct) ||
    cleanProduct.startsWith("商户单号")
  ) {
    if (typeOrCategory === "转账" || typeOrCategory === "群收款") {
      base = counterparty ? `${typeOrCategory}: ${counterparty}` : typeOrCategory;
    } else {
      base = counterparty || typeOrCategory;
    }
  } else if (!counterparty) {
    base = cleanProduct;
  } else if (cleanProduct.includes(counterparty)) {
    base = cleanProduct;
  } else {
    base = `${counterparty} - ${cleanProduct}`;
  }

  if (cleanRemark && !base.includes(cleanRemark)) {
    return base ? `${base}（${cleanRemark}）` : cleanRemark;
  }

  return base;
}

// ─── 日期解析 ─────────────────────────────────────────────────────────────────

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatLocalDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function parseDate(raw: unknown): string {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return formatLocalDate(raw);
  }
  const text = String(raw ?? "").trim();
  const match = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (match) {
    return `${match[1]}-${pad2(Number(match[2]))}-${pad2(Number(match[3]))}`;
  }
  return formatLocalDate(new Date());
}

function parseRawTime(raw: unknown): string {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return `${formatLocalDate(raw)} ${pad2(raw.getHours())}:${pad2(raw.getMinutes())}:${pad2(raw.getSeconds())}`;
  }
  return String(raw ?? "").trim();
}

// ─── 状态判断 ─────────────────────────────────────────────────────────────────

const VALID_STATUSES = [
  "交易成功",
  "支付成功",
  "对方已收钱",
  "已收钱",
  "朋友已收钱",
  "收款成功",
  "已存入零钱",
  "已入账",
  "已收款",
  "已转账",
  "退款成功",
];

function isValidStatus(status: string): boolean {
  return VALID_STATUSES.some((s) => status.includes(s));
}

// ─── 表头列定位 ───────────────────────────────────────────────────────────────

interface ColumnIndexMap {
  time: number;
  typeOrCategory: number;
  counterparty: number;
  product: number;
  direction: number;
  amount: number;
  paymentMethod: number;
  status: number;
  orderNo: number;
  remark: number;
}

function resolveColumns(headerNames: string[], source: BillSource): ColumnIndexMap {
  const findCol = (candidates: string[], fallback: number): number => {
    const idx = headerNames.findIndex((name) =>
      candidates.some((candidate) => name.includes(candidate)),
    );
    return idx >= 0 ? idx : fallback;
  };

  if (source === "alipay") {
    return {
      time: findCol(["交易时间"], 0),
      typeOrCategory: findCol(["交易分类"], 1),
      counterparty: findCol(["交易对方"], 2),
      product: findCol(["商品说明", "商品"], 4),
      direction: findCol(["收/支"], 5),
      amount: findCol(["金额"], 6),
      paymentMethod: findCol(["收/付款方式", "支付方式"], 7),
      status: findCol(["交易状态", "当前状态", "状态"], 8),
      orderNo: findCol(["交易订单号", "交易单号"], 9),
      remark: findCol(["备注"], 11),
    };
  }

  return {
    time: findCol(["交易时间"], 0),
    typeOrCategory: findCol(["交易类型"], 1),
    counterparty: findCol(["交易对方"], 2),
    product: findCol(["商品"], 3),
    direction: findCol(["收/支"], 4),
    amount: findCol(["金额"], 5),
    paymentMethod: findCol(["支付方式"], 6),
    status: findCol(["当前状态", "状态"], 7),
    orderNo: findCol(["交易单号"], 8),
    remark: findCol(["备注"], 10),
  };
}

// ─── 去重指纹 ─────────────────────────────────────────────────────────────────

function makeDuplicateKey(
  date: string,
  type: TransactionType,
  amount: number,
  channel: Channel,
  note: string,
): string {
  return `${date}|${type}|${amount.toFixed(2)}|${channel}|${note.trim()}`;
}

// ─── 文件读取（支持 xlsx/xls/csv，自动识别 UTF-8 / GB18030） ─────────────────

function readWorkbook(file: ArrayBuffer, fileName = ""): XLSX.WorkBook {
  if (fileName.toLowerCase().endsWith(".csv")) {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(file);
    } catch {
      text = new TextDecoder("gb18030").decode(file);
    }
    return XLSX.read(text, { type: "string" });
  }
  return XLSX.read(file, { type: "array", cellDates: true });
}

// ─── 主解析函数 ───────────────────────────────────────────────────────────────

const HEADER_MARKER = "交易时间";

export interface BillParseResult {
  source: BillSource;
  sourceLabel: string;
  rows: BillImportRow[];
  /** 账单元数据（昵称/姓名、时间范围等） */
  meta: string[];
  /** 被跳过的中性/不计收支行数 */
  skippedNeutralCount: number;
  /** 疑似与现有账本重复的条数 */
  duplicateCount: number;
}

export function parseBillFile(
  file: ArrayBuffer,
  fileName = "",
  existingTransactions: Transaction[] = [],
): BillParseResult {
  const workbook = readWorkbook(file, fileName);
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    throw new Error("账单文件为空。");
  }

  const sheet = workbook.Sheets[sheetName];
  const rawRows: unknown[][] = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    defval: "",
    raw: false,
  });

  const meta: string[] = [];
  let headerRowIndex = -1;

  for (let i = 0; i < rawRows.length; i++) {
    const first = String(rawRows[i][0] ?? "").trim();
    if (first === HEADER_MARKER) {
      headerRowIndex = i;
      break;
    }
    if (first && !first.startsWith("---")) {
      meta.push(first);
    }
  }

  if (headerRowIndex === -1) {
    throw new Error(
      "未找到账单表头（交易时间），请确认文件是微信支付或支付宝导出的账单明细。",
    );
  }

  const headerNames = rawRows[headerRowIndex].map((cell) =>
    String(cell ?? "").trim(),
  );
  const source = detectBillSource(meta, headerNames);
  const cols = resolveColumns(headerNames, source);
  const dataRows = rawRows.slice(headerRowIndex + 1);

  const existingCounts = new Map<string, number>();
  for (const tx of existingTransactions) {
    const key = makeDuplicateKey(
      tx.date,
      tx.type,
      tx.amount,
      tx.channel,
      tx.note ?? "",
    );
    existingCounts.set(key, (existingCounts.get(key) ?? 0) + 1);
  }

  const rows: BillImportRow[] = [];
  let skippedNeutralCount = 0;
  let duplicateCount = 0;

  for (const raw of dataRows) {
    if (
      !raw ||
      raw.every((cell) => cell === "" || cell === null || cell === undefined)
    ) {
      continue;
    }

    const direction = String(raw[cols.direction] ?? "").trim();

    if (direction !== "收入" && direction !== "支出") {
      skippedNeutralCount++;
      continue;
    }

    const type: TransactionType = direction === "收入" ? "income" : "expense";
    const rawAmount = raw[cols.amount];
    const amount =
      typeof rawAmount === "number"
        ? rawAmount
        : Number.parseFloat(String(rawAmount).replace(/[^0-9.]/g, ""));

    if (!amount || Number.isNaN(amount) || amount <= 0) {
      continue;
    }

    const typeOrCategory = String(raw[cols.typeOrCategory] ?? "").trim();
    const counterparty = String(raw[cols.counterparty] ?? "").trim();
    const product = String(raw[cols.product] ?? "").trim();
    const paymentMethod = String(raw[cols.paymentMethod] ?? "").trim();
    const status = String(raw[cols.status] ?? "").trim();
    const orderNo = String(raw[cols.orderNo] ?? "").trim();
    const remark = String(raw[cols.remark] ?? "").trim();
    const rawTime = parseRawTime(raw[cols.time]);
    const date = parseDate(raw[cols.time]);
    const channel = guessChannel(paymentMethod, source);
    const category = guessCategory(
      source,
      typeOrCategory,
      counterparty,
      product,
      type,
    );
    const note = buildNote(typeOrCategory, counterparty, product, remark);

    const parsedRaw: ParsedBillRawRow = {
      rawTime,
      typeOrCategory,
      counterparty,
      product,
      direction,
      amount,
      paymentMethod,
      status,
      orderNo,
    };

    const valid = isValidStatus(status);
    const dupKey = makeDuplicateKey(date, type, amount, channel, note);
    const remainingExisting = existingCounts.get(dupKey) ?? 0;
    const isDuplicate = remainingExisting > 0;
    if (isDuplicate) {
      existingCounts.set(dupKey, remainingExisting - 1);
      duplicateCount++;
    }

    let skipReason: string | undefined;
    if (!valid) {
      skipReason = `状态“${status}”，默认跳过`;
    } else if (isDuplicate) {
      skipReason = "账本中已存在相同记录，默认跳过";
    }

    rows.push({
      date,
      type,
      amount,
      channel,
      category,
      note,
      raw: parsedRaw,
      isDuplicate,
      skipped: !valid || isDuplicate,
      skipReason,
    });
  }

  return {
    source,
    sourceLabel: BILL_SOURCE_LABELS[source],
    rows,
    meta,
    skippedNeutralCount,
    duplicateCount,
  };
}
