import * as OpenCC from "opencc-js";

const toTraditionalTw = OpenCC.Converter({ from: "cn", to: "tw" });
const toTraditionalHk = OpenCC.Converter({ from: "cn", to: "hk" });
const toSimplifiedFromTw = OpenCC.Converter({ from: "tw", to: "cn" });
const toSimplifiedFromHk = OpenCC.Converter({ from: "hk", to: "cn" });

/**
 * Curated bidirectional artist alias groups (Simplified Chinese <-> English/Spotify artist name).
 * Each group contains equivalent names for the same artist so queries like
 * "爱在西元前 周杰伦" seamlessly find and rank "愛在西元前 — Jay Chou".
 */
export const CHINESE_ARTIST_ALIAS_GROUPS: readonly (readonly string[])[] = [
  ["周杰伦", "Jay Chou"],
  ["陈奕迅", "Eason Chan"],
  ["林俊杰", "JJ Lin"],
  ["邓紫棋", "G.E.M.", "GEM"],
  ["五月天", "Mayday"],
  ["蔡依林", "Jolin Tsai"],
  ["王力宏", "Wang Leehom", "Leehom Wang"],
  ["陶喆", "David Tao"],
  ["孙燕姿", "Stefanie Sun"],
  ["张学友", "Jacky Cheung"],
  ["梁静茹", "Fish Leong"],
  ["莫文蔚", "Karen Mok"],
  ["告五人", "Accusefive"],
  ["草东没有派对", "No Party For Cao Dong"],
  ["落日飞车", "Sunset Rollercoaster"],
  ["林宥嘉", "Yoga Lin"],
  ["田馥甄", "Hebe Tien"],
  ["苏打绿", "Sodagreen"],
  ["鱼丁糸", "oaeen"],
  ["杨丞琳", "Rainie Yang"],
  ["张惠妹", "aMEI", "A-Mei", "Amit"],
  ["王菲", "Faye Wong"],
  ["方大同", "Khalil Fong"],
  ["袁娅维", "Tia Ray", "TIA RAY"],
  ["周深", "Zhou Shen", "Charlie Zhou"],
  ["汪苏泷", "Silence Wang"],
  ["华晨宇", "Hua Chenyu"],
  ["李荣浩", "Ronghao Li"],
  ["薛之谦", "Joker Xue"],
  ["毛不易", "Mao Buyi"],
  ["许嵩", "Vae"],
  ["张杰", "Jason Zhang"],
  ["张艺兴", "LAY"],
  ["王嘉尔", "Jackson Wang"],
  ["邓丽君", "Teresa Teng"],
  ["张国荣", "Leslie Cheung"],
  ["梅艳芳", "Anita Mui"],
  ["谭咏麟", "Alan Tam"],
  ["陈百强", "Danny Chan"],
  ["谢霆锋", "Nicholas Tse"],
  ["古巨基", "Leo Ku"],
  ["杨千嬅", "Miriam Yeung"],
  ["容祖儿", "Joey Yung"],
  ["李克勤", "Hacken Lee"],
  ["郑秀文", "Sammi Cheng"],
  ["刘德华", "Andy Lau"],
  ["郭富城", "Aaron Kwok"],
  ["黎明", "Leon Lai"],
  ["任贤齐", "Richie Jen"],
  ["张信哲", "Jeff Chang"],
  ["张宇", "Phil Chang"],
  ["齐秦", "Chyi Chin"],
  ["潘玮柏", "Wilber Pan"],
  ["萧敬腾", "Jam Hsiao"],
  ["徐佳莹", "LaLa Hsu"],
  ["韦礼安", "WeiBird"],
  ["周兴哲", "Eric Chou"],
  ["吴青峰", "Qing Feng Wu", "Wu Qing Feng"],
  ["热狗", "MC HotDog"],
  ["顽童", "MJ116", "顽童MJ116"],
  ["瘦子", "E.SO"],
  ["蛋堡", "Soft Lipa"],
  ["胡彦斌", "Tiger Hu"],
  ["张靓颖", "Jane Zhang"],
  ["刘若英", "Rene Liu"],
  ["范玮琪", "Christine Fan"],
  ["张韶涵", "Angela Chang"],
  ["萧亚轩", "Elva Hsiao"],
  ["蔡健雅", "Tanya Chua"],
  ["戴佩妮", "Penny Tai"],
  ["陈绮贞", "Cheer Chen"],
  ["张悬", "Deserts Chang"],
  ["安溥", "anpu"],
  ["卢广仲", "Crowd Lu"],
  ["魏如萱", "waa wei"],
  ["彭佳慧", "Julia Peng"],
  ["黄丽玲", "A-Lin"],
  ["动力火车", "Power Station"],
  ["飞儿乐团", "F.I.R."],
  ["苏见信", "Shin"],
  ["范晓萱", "Mavis Fan"],
  ["周传雄", "Steve Chou"],
  ["光良", "Michael Wong"],
  ["品冠", "Victor Wong"],
  ["阿杜", "A-Do"],
  ["伍佰", "Wu Bai", "Wu Bai & China Blue"],
  ["罗大佑", "Lo Ta-yu", "Lo Ta Yu"],
  ["李宗盛", "Jonathan Lee"],
  ["陈慧琳", "Kelly Chen"],
  ["梁咏琪", "Gigi Leung"],
  ["许志安", "Andy Hui"],
  ["苏永康", "William So"],
  ["林忆莲", "Sandy Lam"],
  ["叶倩文", "Sally Yeh"],
  ["林子祥", "George Lam"],
  ["张敬轩", "Hins Cheung"],
  ["卫兰", "Janice Vidal"],
  ["周柏豪", "Pakho Chau"],
  ["陈柏宇", "Jason Chan"],
  ["林家谦", "Terence Lam"],
  ["姜涛", "Keung To"],
  ["张天赋", "MC Cheung", "MC 张天赋"],
  ["薛凯琪", "Fiona Sit"],
  ["侧田", "Justin Lo"],
  ["谢安琪", "Kay Tse"],
  ["王菀之", "Ivana Wong"],
  ["卢巧音", "Candy Lo"],
  ["吴雨霏", "Kary Ng"],
  ["郑中基", "Ronald Cheng"],
  ["黄耀明", "Anthony Wong"],
  ["达明一派", "Tat Ming Pair"],
  ["草蜢", "Grasshopper"],
  ["逃跑计划", "Escape Plan"],
  ["橘子海", "Orange Ocean"],
  ["万能青年旅店", "Omnipotent Youth Society"],
  ["康姆士", "COM'Z"],
  ["椅子乐团", "The Chairs"],
  ["甜约翰", "Sweet John"],
  ["美秀集团", "Amazing Show"],
  ["茄子蛋", "EggPlantEgg"],
  ["八三夭", "831"],
  ["麋先生", "Mixer"],
  ["毕书尽", "Bii"],
  ["高尔宣", "OSN"],
  ["娄峻硕", "SHOU"],
  ["黄宣", "YELLOW"],
  ["窦靖童", "Leah Dou"],
  ["朴树", "Pu Shu"],
  ["许巍", "Xu Wei"],
  ["赵雷", "Zhao Lei"],
  ["陈粒", "Chen Li"],
  ["单依纯", "Shan Yichun"],
  ["郭顶", "Guo Ding"],
  ["新裤子", "New Pants"],
  ["重塑雕像的权利", "Re-TROS"],
  ["痛仰", "Miserable Faith"],
  ["回春丹", "Young Dan"],
  ["凤凰传奇", "Phoenix Legend"],
  ["王心凌", "Cyndi Wang"],
  ["周笔畅", "Bibi Zhou"],
  ["李宇春", "Chris Lee"],
  ["那英", "Na Ying"],
  ["韩红", "Han Hong"],
  ["谭维维", "Tan Weiwei"],
  ["郁可唯", "Yisa Yu"],
  ["张碧晨", "Diamond Zhang"],
  ["胡夏", "Hu Xia"],
  ["林志炫", "Terry Lin"],
  ["张雨生", "Chang Yu-sheng"],
  ["陈淑桦", "Sarah Chen"],
  ["辛晓琪", "Winnie Hsin"],
  ["万芳", "Wan Fang"],
  ["顺子", "Shunza"],
  ["李玟", "CoCo Lee"],
  ["庾澄庆", "Harlem Yu"],
  ["温岚", "Landy Wen"],
  ["阿桑", "A-Sun"],
  ["汪峰", "Wang Feng"],
  ["窦唯", "Dou Wei"],
  ["崔健", "Cui Jian"],
  ["徐若瑄", "Vivian Hsu"],
  ["许茹芸", "Valen Hsu"],
  ["陈势安", "Andrew Tan"],
  ["杨宗纬", "Aska Yang"],
  ["范逸臣", "Van Fan"],
  ["张震岳", "Ayal Komod", "Chang Chen-yue"],
  ["郑伊健", "Ekin Cheng"],
  ["陈小春", "Jordan Chan"],
  ["王杰", "Dave Wang"],
  ["周华健", "Wakin Chau", "Emil Chau"],
  ["费玉清", "Fei Yu-ching"],
  ["蔡琴", "Tsai Chin"],
  ["赵传", "Chief Chao"],
  ["黄品源", "Huang Pin-yuan"],
  ["迪克牛仔", "Dick Cowboy"],
  ["信乐团", "Shin Band"],
  ["老王乐队", "Your Woman Sleep With Others"],
  ["傻子与白痴", "Fool and Idiot"],
  ["康士坦的变化球", "KST"],
  ["理想混蛋", "Bestards"],
  ["房东的猫", "The Landlord's Cat"],
  ["棱镜", "Prism"],
  ["焦迈奇", "Jiao Maiqi"],
  ["颜人中", "Yan Renzhong"],
  ["告五人", "Accusefive"],
];

interface AliasEntry {
  canonicalCn: string;
  traditionalCn: string;
  primaryEnglish: string;
  allNormalized: string[];
}

const aliasLookupByNormalized = new Map<string, AliasEntry>();
const chineseAliasPatterns: Array<{ cn: string; trad: string; english: string }> = [];

function normalizeLookupKey(value: string): string {
  return toSimplifiedChinese(value)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, "");
}

for (const group of CHINESE_ARTIST_ALIAS_GROUPS) {
  const canonicalCn = toSimplifiedChinese(group[0] ?? "");
  const primaryEnglish = group.find((name) => /[A-Za-z]/.test(name)) ?? "";
  if (!canonicalCn || !primaryEnglish) continue;
  const traditionalCn = toTraditionalChinese(canonicalCn);
  const allNormalized = [...new Set(group.map(normalizeLookupKey).filter(Boolean))];
  const entry: AliasEntry = {
    canonicalCn,
    traditionalCn,
    primaryEnglish,
    allNormalized,
  };
  for (const key of allNormalized) {
    if (!aliasLookupByNormalized.has(key)) {
      aliasLookupByNormalized.set(key, entry);
    }
  }
  chineseAliasPatterns.push({ cn: canonicalCn, trad: traditionalCn, english: primaryEnglish });
}

// Match longer artist names first (e.g. "草东没有派对" before shorter substrings).
chineseAliasPatterns.sort((left, right) => right.cn.length - left.cn.length);

export function containsHanScript(value: string): boolean {
  return /\p{Script=Han}/u.test(value);
}

export function toSimplifiedChinese(value: string): string {
  if (!containsHanScript(value)) return value;
  return toSimplifiedFromHk(toSimplifiedFromTw(value));
}

export function toTraditionalChinese(value: string): string {
  if (!containsHanScript(value)) return value;
  return toTraditionalTw(value);
}

export function toTraditionalHongKong(value: string): string {
  if (!containsHanScript(value)) return value;
  return toTraditionalHk(value);
}

/**
 * Returns all canonical normalized aliases (Simplified Chinese + English) for an artist name.
 */
export function expandArtistAliases(artistName: string): string[] {
  const key = normalizeLookupKey(artistName);
  if (!key) return [];
  const entry = aliasLookupByNormalized.get(key);
  if (!entry) return [key];
  return entry.allNormalized;
}

/**
 * Formats an artist name for Simplified Chinese display (e.g. on Feishu cards):
 * - Known Chinese artists with English Spotify names (e.g. "Jay Chou", "G.E.M.") -> "周杰伦", "邓紫棋"
 * - Traditional Chinese artist names (e.g. "周杰倫", "劉若英") -> "周杰伦", "刘若英"
 * - Non-Chinese artists (e.g. "Coldplay", "The Weeknd") -> unchanged
 */
export function formatChineseArtistDisplayName(artistName: string): string {
  const trimmed = artistName.trim();
  if (!trimmed) return trimmed;
  const key = normalizeLookupKey(trimmed);
  const entry = aliasLookupByNormalized.get(key);
  if (entry) return entry.canonicalCn;
  if (containsHanScript(trimmed)) return toSimplifiedChinese(trimmed);
  return trimmed;
}

/**
 * Formats a comma/顿号-delimited artist string or array for Simplified Chinese display.
 */
export function formatChineseArtistsList(artists: readonly { name: string }[] | string): string {
  if (typeof artists === "string") {
    const parts = artists
      .split(/[、,，]/)
      .map((part) => formatChineseArtistDisplayName(part))
      .filter(Boolean);
    return parts.join("、") || "未知歌手";
  }
  const names = artists
    .map((artist) => formatChineseArtistDisplayName(artist.name))
    .filter(Boolean);
  return names.join("、") || "未知歌手";
}

/**
 * Replaces known Chinese artist names inside a query with their Spotify English artist name.
 */
export function replaceChineseArtistsWithEnglish(query: string): string {
  if (!containsHanScript(query)) return query;
  const simplified = toSimplifiedChinese(query);
  let replaced = simplified;
  for (const item of chineseAliasPatterns) {
    if (replaced.includes(item.cn)) {
      replaced = replaced.split(item.cn).join(` ${item.english} `);
    }
  }
  return replaced.replace(/\s+/g, " ").trim();
}

/**
 * Generates prioritized Spotify search query variants for Chinese queries:
 * 1. Original query
 * 2. Traditional Chinese title + English artist name (highest Spotify C-pop hit rate)
 * 3. Traditional Chinese query
 * 4. Simplified title + English artist name (if distinct)
 */
export function buildSpotifyQueryVariants(rawQuery: string): string[] {
  const query = rawQuery.trim();
  if (!query || !containsHanScript(query)) {
    return query ? [query] : [];
  }

  const variants: string[] = [query];
  const seen = new Set<string>([query.toLowerCase()]);
  const add = (candidate: string): void => {
    const cleaned = candidate.replace(/\s+/g, " ").trim();
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    variants.push(cleaned);
  };

  const withEnglishArtist = replaceChineseArtistsWithEnglish(query);
  const traditionalWithEnglishArtist = toTraditionalChinese(withEnglishArtist);
  const traditionalOnly = toTraditionalChinese(query);
  const traditionalHkOnly = toTraditionalHongKong(query);

  // Best Spotify hit for Mandopop/Cantopop: Traditional song title + English artist name.
  add(traditionalWithEnglishArtist);
  // Traditional Chinese (Taiwan standard) for both title & artist.
  add(traditionalOnly);
  // Hong Kong Traditional variant if distinct (e.g., 裡 vs 裏).
  add(traditionalHkOnly);
  // Simplified title + English artist name.
  add(withEnglishArtist);

  return variants.slice(0, 4);
}
