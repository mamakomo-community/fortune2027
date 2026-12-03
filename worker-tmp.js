// 公式LINE「行動分析鑑定｜URANAI資格講座」(@943peyno) 用 自動返信Bot
// Cloudflare Worker (ES Modules形式)
//
// 役割: 登録者が生年月日をテキストで送ると、日干支から天中殺タイプを判定し、
//       対応する2027年運勢鑑定書PDFのダウンロードリンクを Reply API で返す。
//       あわせて「診断」と送ると、行動分析鑑定士 適性診断 (全6問・はい/いいえ) が始まる。
//
// 必要な環境変数 (wrangler secret で設定。コードに直書きしないこと):
//   LINE_CHANNEL_SECRET        … LINE Developers のチャネルシークレット
//   LINE_CHANNEL_ACCESS_TOKEN  … LINE Developers のチャネルアクセストークン (長期)
//   PDF_URLS_JSON (任意)       … タイプ別PDF URLを上書きするJSON。未設定なら下のプレースホルダを使う

// ============ 定数 ============

const STEMS = ["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸"]; // 十干
const BRANCHES = ["子", "丑", "寅", "卯", "辰", "巳", "午", "未", "申", "酉", "戌", "亥"]; // 十二支

// 旬 (日干支インデックスを10で割ったグループ) → 天中殺タイプ
// 0:甲子旬→戌亥 / 1:甲戌旬→申酉 / 2:甲申旬→午未 / 3:甲午旬→辰巳 / 4:甲辰旬→寅卯 / 5:甲寅旬→子丑
const TENCHUSATSU_BY_JUN = ["戌亥", "申酉", "午未", "辰巳", "寅卯", "子丑"];

// 日干支計算のアンカー: 2000-01-01 は 戊午 (60干支インデックス 54、甲子=0)
const ANCHOR = { utc: Date.UTC(2000, 0, 1), index: 54 };
const DAY_MS = 24 * 60 * 60 * 1000;

// タイプ別PDFのURL。Bot自身の短いリダイレクトURL (/f/番号) を使う。
// 実ファイルは GitHub Pages 上の日本語ファイル名のまま。
const PDF_URLS = {
  "子丑": "https://line-fortune-bot.sushipan25.workers.dev/f/1",
  "寅卯": "https://line-fortune-bot.sushipan25.workers.dev/f/2",
  "辰巳": "https://line-fortune-bot.sushipan25.workers.dev/f/3",
  "午未": "https://line-fortune-bot.sushipan25.workers.dev/f/4",
  "申酉": "https://line-fortune-bot.sushipan25.workers.dev/f/5",
  "戌亥": "https://line-fortune-bot.sushipan25.workers.dev/f/6",
};

// 短いURL (/s/番号) の飛び先: ステップ配信で使う外部ページ
// "1" = セミナー申込LP (ステップ配信2日目で使用)
export const SHORT_LINK_REDIRECTS = {
  "1": "https://muse.ai/s/seminashen-ip-lp-xsxv6xahxaavxcxfxw/3xH0VzfdF1M6W2C045uT-ZQnalBQ2yp7RD1_MYj2Wdc",
};

// クリック計数の KV キー (/s/番号 ごと)
const CLICK_COUNT_KEYS = { "1": "s1" };

/**
 * 短縮URLのクリック数を +1 する (ベストエフォート)。
 * KV (env.CLICKS) が未バインド・読み書き失敗でも例外を投げず、呼び出し側のリダイレクトを妨げない。
 */
export async function incrementClickCount(env, key) {
  try {
    if (!env || !env.CLICKS) return;
    const current = Number.parseInt((await env.CLICKS.get(key)) ?? "0", 10);
    const next = (Number.isFinite(current) ? current : 0) + 1;
    await env.CLICKS.put(key, String(next));
  } catch (e) {
    console.error("click count increment failed:", e);
  }
}

/** 現在のクリック数を返す。KV未バインド・値が不正な場合は 0。 */
export async function getClickCount(env, key) {
  try {
    if (!env || !env.CLICKS) return 0;
    const n = Number.parseInt((await env.CLICKS.get(key)) ?? "0", 10);
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

// 短いURL (/f/番号) の飛び先: GitHub Pages 上の実PDF
const PDF_REDIRECTS = {
  "1": "https://mamakomo-community.github.io/fortune2027/2027%E5%B9%B4%E9%81%8B%E5%8B%A2%E9%91%91%E5%AE%9A%E6%9B%B8_%E5%AD%90%E4%B8%91%E5%A4%A9%E4%B8%AD%E6%AE%BA.pdf",
  "2": "https://mamakomo-community.github.io/fortune2027/2027%E5%B9%B4%E9%81%8B%E5%8B%A2%E9%91%91%E5%AE%9A%E6%9B%B8_%E5%AF%85%E5%8D%AF%E5%A4%A9%E4%B8%AD%E6%AE%BA.pdf",
  "3": "https://mamakomo-community.github.io/fortune2027/2027%E5%B9%B4%E9%81%8B%E5%8B%A2%E9%91%91%E5%AE%9A%E6%9B%B8_%E8%BE%B0%E5%B7%B3%E5%A4%A9%E4%B8%AD%E6%AE%BA.pdf",
  "4": "https://mamakomo-community.github.io/fortune2027/2027%E5%B9%B4%E9%81%8B%E5%8B%A2%E9%91%91%E5%AE%9A%E6%9B%B8_%E5%8D%88%E6%9C%AA%E5%A4%A9%E4%B8%AD%E6%AE%BA.pdf",
  "5": "https://mamakomo-community.github.io/fortune2027/2027%E5%B9%B4%E9%81%8B%E5%8B%A2%E9%91%91%E5%AE%9A%E6%9B%B8_%E7%94%B3%E9%85%89%E5%A4%A9%E4%B8%AD%E6%AE%BA.pdf",
  "6": "https://mamakomo-community.github.io/fortune2027/2027%E5%B9%B4%E9%81%8B%E5%8B%A2%E9%91%91%E5%AE%9A%E6%9B%B8_%E6%88%8C%E4%BA%A5%E5%A4%A9%E4%B8%AD%E6%AE%BA.pdf",
};

// ============ 純粋ロジック (テスト対象) ============

/**
 * テキストから生年月日を抽出する。
 * 対応形式: 1983/4/2, 1983-04-02, 1983年4月2日, 19830402 (前後の文章・空白は許容)
 * @returns {{year:number, month:number, day:number} | null} 読み取れない/ありえない日付は null
 */
export function parseBirthDate(text) {
  if (typeof text !== "string") return null;
  const t = text.trim();

  const patterns = [
    /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/,
    /(\d{4})[/-](\d{1,2})[/-](\d{1,2})/,
    /(\d{4})(\d{2})(\d{2})/,
  ];

  for (const re of patterns) {
    const m = t.match(re);
    if (!m) continue;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (!isValidDate(year, month, day)) return null; // マッチしたが日付として不正 → エラー扱い
    return { year, month, day };
  }
  return null;
}

/** 実在する日付かどうか (13月、2月30日などを弾く)。年は1900〜来年までを許容。 */
export function isValidDate(year, month, day) {
  const thisYear = new Date().getUTCFullYear();
  if (!Number.isInteger(year) || year < 1900 || year > thisYear + 1) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/**
 * 日干支の60干支インデックス (甲子=0) を返す。
 */
export function dayPillarIndex(year, month, day) {
  const utc = Date.UTC(year, month - 1, day);
  const diffDays = Math.round((utc - ANCHOR.utc) / DAY_MS);
  return (((ANCHOR.index + diffDays) % 60) + 60) % 60;
}

/** 60干支インデックス → 干支の名前 (例: 54 → "戊午") */
export function dayPillarName(index) {
  return STEMS[index % 10] + BRANCHES[index % 12];
}

/** 60干支インデックス → 天中殺タイプ (例: 0 → "戌亥") */
export function tenchusatsuType(index) {
  return TENCHUSATSU_BY_JUN[Math.floor(index / 10)];
}

/** 生年月日 → { index, pillarName, type } */
export function fortuneFor(year, month, day) {
  const index = dayPillarIndex(year, month, day);
  return { index, pillarName: dayPillarName(index), type: tenchusatsuType(index) };
}

/** タイプ別PDF URL (env の PDF_URLS_JSON があればそちらを優先) */
export function getPdfUrls(env) {
  if (env && typeof env.PDF_URLS_JSON === "string" && env.PDF_URLS_JSON) {
    try {
      const parsed = JSON.parse(env.PDF_URLS_JSON);
      return { ...PDF_URLS, ...parsed };
    } catch {
      // JSONが壊れていたらデフォルトにフォールバック
    }
  }
  return PDF_URLS;
}

/** 判定結果の返信文（2026-12-02 濱中さんの確定文面） */
export function buildResultText(type, pdfUrl) {
  return (
    `お待たせしましたー😍✨\n\n` +
    `あなたの天中殺は\n` +
    `【${type}天中殺】です！\n\n` +
    `╋━━━━━━━━━━╋\n` +
    `＼有料級！全34ページ／\n` +
    `2027年 運勢＆開運Action\n` +
    `あなたの天中殺タイプ別鑑定書\n` +
    `╋━━━━━━━━━━╋\n\n` +
    `2027年の運勢はもちろん、\n` +
    `運気を活かすための具体的な行動も\n` +
    `たっぷり詰め込んでいます❤️\n\n` +
    `▼鑑定書のダウンロードはこちら\n` +
    `${pdfUrl}\n\n` +
    `ぜひ、2027年をより良い一年にするために\n` +
    `活用してくださいね😆✨`
  );
}

/** 日付が読み取れなかったときの案内文 */
export const GUIDE_TEXT =
  "生年月日を送っていただければ、あなたの天中殺タイプの「2027年運勢鑑定書」をお送りします。\n\n" +
  "書き方はこちらです（例）\n" +
  "1983/4/2\n" +
  "1983-04-02\n" +
  "1983年4月2日\n" +
  "19830402\n\n" +
  "このどれかの形で送ってくださいね。";

// ============ 行動分析鑑定士 適性診断 ============
//
// フロー: テキスト「診断」(または postback data="diag:start") で開始し、
// 全6問をクイックリプライ (はい/いいえ) で1問ずつ進める。
// Worker はステートレスなので、状態 (質問番号・スコア) は postback の
// data パラメータに埋め込んで持ち回る (KV不使用)。
// data 形式: "diag:q=<回答した質問の0始まり番号>;s=<その時点までのスコア>;a=<1:はい/0:いいえ>"

export const DIAGNOSIS_QUESTIONS = [
  "変わってるって言われるのが褒め言葉",
  "人と同じようなことをするのが嫌い",
  "だけど、人の目や行動も気になる",
  "このまま会社員として働いていたくない",
  "ずっと何かしたいと思っている",
  "人の相談に乗ることが多い／頼られやすい",
];

// 診断結果文 (2026-12-02 短縮版。バナーとセットで送る。チャッピー作成)
export const DIAGNOSIS_RESULTS = {
  A:
    `行動分析鑑定士に\n` +
    `めちゃくちゃ向いているかも😍\n\n` +
    `人とは違うことがしたいあなたは、\n` +
    `普通の占いでは満足出来ないかも！？\n\n` +
    `行動分析鑑定は、\n` +
    `運勢だけでなく、その人の性質を読み解き、\n` +
    `具体的な行動までアドバイス出来るんです✨\n\n` +
    `他の占い師と差別化出来る\n` +
    `鑑定士になってみませんか？\n\n` +
    `明日は、私が実際に鑑定している様子を\n` +
    `お届けしますので、お楽しみに❤️`,
  B:
    `行動分析鑑定士として\n` +
    `活かせる素質があるかも😍\n\n` +
    `せっかく占いを学ぶなら、\n` +
    `運勢を伝えるだけではなく、\n` +
    `人の行動を後押し出来る鑑定を\n` +
    `学んでみませんか？\n\n` +
    `その人の性質を読み解き、\n` +
    `どう行動すればいいかまで分かるのが、\n` +
    `行動分析鑑定なんです✨\n\n` +
    `副業から始めることも出来ますよ🙌\n\n` +
    `明日は、私が実際に鑑定している様子を\n` +
    `お届けしますので、お楽しみに❤️`,
  C:
    `まずは、自分の性質や強みを\n` +
    `知るところから始めてみませんか☺️？\n\n` +
    `当てはまる数が少ないからといって、\n` +
    `鑑定士に向いていないわけではありません！\n\n` +
    `行動分析鑑定は、\n` +
    `運勢だけでなく、性質や強み、\n` +
    `具体的な行動まで分かるんです✨\n\n` +
    `自分や家族への理解も深まるので、\n` +
    `普通の占いとは違った面白さがありますよ！\n\n` +
    `明日は、私が実際に鑑定している様子を\n` +
    `お届けしますので、お楽しみに❤️`,
};

export const DIAGNOSIS_BANNER_URLS = {
  A: "https://mamakomo-community.github.io/fortune2027/diag-banner-a.jpg",
  B: "https://mamakomo-community.github.io/fortune2027/diag-banner-b.jpg",
  C: "https://mamakomo-community.github.io/fortune2027/diag-banner-c.jpg",
};

export const DIAGNOSIS_BANNER_ALT = {
  A: "診断結果｜5〜6個当てはまったあなた！行動分析鑑定士にめちゃくちゃ向いてる！",
  B: "診断結果｜3〜4個当てはまったあなた！活かせる素質があるかも！",
  C: "診断結果｜0〜2個当てはまったあなた！まずは自分の強みを知るところから！",
};

/** 診断結果バナーのFlexメッセージ (判定を一目で伝える) */
export function buildDiagnosisBannerFlex(key) {
  return {
    type: "flex",
    altText: DIAGNOSIS_BANNER_ALT[key],
    contents: {
      type: "bubble",
      hero: {
        type: "image",
        url: DIAGNOSIS_BANNER_URLS[key],
        size: "full",
        aspectRatio: "1468:1071",
        aspectMode: "cover",
      },
    },
  };
}

/** 診断開始時の導入文 */
export const DIAGNOSIS_INTRO_TEXT =
  "╋━━━━━━━━━━╋\n" +
  "＼あなたは向いている！？／\n" +
  "行動分析鑑定士 適性診断\n" +
  "╋━━━━━━━━━━╋\n\n" +
  "6つの質問に答えるだけで、\n" +
  "簡単にチェック出来ますよ！\n\n" +
  "下のボタンから「はい／いいえ」で答えてくださいね❤️";

/** テキストが診断開始トリガーかどうか */
export function isDiagnosisTrigger(text) {
  if (typeof text !== "string") return false;
  const t = text.trim();
  return t === "診断" || t.startsWith("診断してみる");
}

/** スコア → 結果キー (A:5〜6 / B:3〜4 / C:0〜2) */
export function diagnosisResultKey(score) {
  if (score >= 5) return "A";
  if (score >= 3) return "B";
  return "C";
}

/** postback data を組み立てる (q=回答する質問の0始まり番号, s=その時点までのスコア, a=回答) */
export function buildDiagnosisData(q, score, answer) {
  return `diag:q=${q};s=${score};a=${answer ? 1 : 0}`;
}

/** postback data をパースする。診断用でなければ null */
export function parseDiagnosisData(data) {
  if (typeof data !== "string") return null;
  const m = data.match(/^diag:q=(\d+);s=(\d+);a=([01])$/);
  if (!m) return null;
  const q = Number(m[1]);
  const score = Number(m[2]);
  if (q < 0 || q >= DIAGNOSIS_QUESTIONS.length) return null;
  if (score < 0 || score > DIAGNOSIS_QUESTIONS.length) return null;
  return { q, score, answer: m[3] === "1" };
}

/**
 * 回答1つを受けて次の状態を返す純粋関数。
 * @returns {{done:false, q:number, score:number} | {done:true, score:number, key:string}}
 */
export function advanceDiagnosis(state) {
  const score = state.score + (state.answer ? 1 : 0);
  const nextQ = state.q + 1;
  if (nextQ >= DIAGNOSIS_QUESTIONS.length) {
    return { done: true, score, key: diagnosisResultKey(score) };
  }
  return { done: false, q: nextQ, score };
}

/** 質問メッセージ (クイックリプライ付き) を組み立てる。q は0始まり、score はその時点までのスコア */
export function buildQuestionMessage(q, score) {
  return {
    type: "text",
    text: `【質問${q + 1}／${DIAGNOSIS_QUESTIONS.length}】\n${DIAGNOSIS_QUESTIONS[q]}`,
    quickReply: {
      items: [
        {
          type: "action",
          action: {
            type: "postback",
            label: "はい",
            data: buildDiagnosisData(q, score, true),
            displayText: "はい",
          },
        },
        {
          type: "action",
          action: {
            type: "postback",
            label: "いいえ",
            data: buildDiagnosisData(q, score, false),
            displayText: "いいえ",
          },
        },
      ],
    },
  };
}

/** 診断開始時の返信メッセージ群 (導入文 + 質問1) */
export function buildDiagnosisStartMessages() {
  return [
    { type: "text", text: DIAGNOSIS_INTRO_TEXT },
    buildQuestionMessage(0, 0),
  ];
}

/** テキストを LINE の1メッセージ上限 (5000文字) に収まるよう段落単位で分割する */
export function splitTextForLine(text, limit = 4500) {
  if (text.length <= limit) return [text];
  const parts = [];
  let current = "";
  for (const block of text.split("\n\n")) {
    const candidate = current ? current + "\n\n" + block : block;
    if (candidate.length <= limit) {
      current = candidate;
    } else {
      if (current) parts.push(current);
      current = block;
    }
  }
  if (current) parts.push(current);
  return parts;
}

// 診断結果の直後に送るリール紹介文 (2026-12-02 濱中さん確定版)
export const DIAGNOSIS_REEL_TEXT =
  `行動分析鑑定の適性診断は\n` +
  `いかがでしたか☺️？\n\n` +
  `意外と当てはまってること多いなと\n` +
  `感じた方もいたのでは☺️\n\n` +
  `占いよりスゴイ！と言われる\n` +
  `行動分析鑑定って、\n` +
  `実際にどんな鑑定をするのか？\n` +
  `気になりませんか😆？\n\n` +
  `その人の性質を読み解くだけでなく、\n` +
  `どう行動すればいいのか？まで\n` +
  `アドバイス出来るのが面白いところ✨\n\n` +
  `私が実際に鑑定している様子を\n` +
  `ぜひ、見てみてくださいねー❤️\n\n` +
  `▼鑑定の様子はこちら\n` +
  `マネタイズ鑑定 コツコツの人\n` +
  `https://www.instagram.com/reel/DHfu6z2zlVn/`;

export const REEL_URL = "https://www.instagram.com/reel/DHfu6z2zlVn/";
export const REEL_BANNER_URL =
  "https://mamakomo-community.github.io/fortune2027/reel-monetize-banner.jpg";

// リール紹介Flexの本文 (末尾の誘導部分はバナー画像とボタンが担う)
export const DIAGNOSIS_REEL_BODY =
  `行動分析鑑定の適性診断は\n` +
  `いかがでしたか☺️？\n\n` +
  `意外と当てはまってること多いなと\n` +
  `感じた方もいたのでは☺️\n\n` +
  `占いよりスゴイ！と言われる\n` +
  `行動分析鑑定って、\n` +
  `実際にどんな鑑定をするのか？\n` +
  `気になりませんか😆？\n\n` +
  `その人の性質を読み解くだけでなく、\n` +
  `どう行動すればいいのか？まで\n` +
  `アドバイス出来るのが面白いところ✨\n\n` +
  `私が実際に鑑定している様子を\n` +
  `ぜひ、見てみてくださいねー❤️`;

/** リール紹介のFlexメッセージ (バナー画像タップでもボタンでもリールが開く) */
export function buildReelFlexMessage() {
  return {
    type: "flex",
    altText: DIAGNOSIS_REEL_TEXT,
    contents: {
      type: "bubble",
      hero: {
        type: "image",
        url: REEL_BANNER_URL,
        size: "full",
        aspectRatio: "1040:1849",
        aspectMode: "cover",
        action: { type: "uri", uri: REEL_URL },
      },
      body: {
        type: "box",
        layout: "vertical",
        contents: [{ type: "text", text: DIAGNOSIS_REEL_BODY, wrap: true, size: "sm" }],
      },
      footer: {
        type: "box",
        layout: "vertical",
        contents: [
          {
            type: "button",
            style: "primary",
            color: "#0A193C",
            action: { type: "uri", label: "▼鑑定の様子を見る", uri: REEL_URL },
          },
        ],
      },
    },
  };
}

/** 結果返信のメッセージ群 (結果バナー＋短い文章。リール紹介は翌日のステップ配信で送るため付けない)
 *  displayName があれば、最初の文章の冒頭に「○○さんは」を差し込む */
export function buildResultMessages(score, displayName) {
  const key = diagnosisResultKey(score);
  const texts = splitTextForLine(DIAGNOSIS_RESULTS[key])
    .slice(0, 4)
    .map((text) => ({ type: "text", text }));
  if (displayName && texts.length > 0) {
    texts[0] = { type: "text", text: `${displayName}さんは\n${texts[0].text}` };
  }
  return [buildDiagnosisBannerFlex(key), ...texts];
}

/** LINEプロフィールから表示名を取得する (失敗時は null) */
export async function fetchDisplayName(userId, accessToken) {
  if (!userId || !accessToken) return null;
  try {
    const res = await fetch(`https://api.line.me/v2/bot/profile/${userId}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return null;
    const profile = await res.json();
    return profile.displayName || null;
  } catch {
    return null;
  }
}

// ============ LINE 署名検証 ============

/** X-Line-Signature をチャネルシークレットで検証する (HMAC-SHA256, base64) */
export async function verifySignature(bodyText, signature, channelSecret) {
  if (!signature || !channelSecret) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(channelSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(bodyText));
  const expected = btoa(String.fromCharCode(...new Uint8Array(mac)));
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  }
  return diff === 0;
}

// ============ LINE Reply API ============

async function replyMessages(replyToken, messages, accessToken) {
  const res = await fetch("https://api.line.me/v2/bot/message/reply", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      replyToken,
      messages,
    }),
  });
  if (!res.ok) {
    console.error("LINE reply failed:", res.status, await res.text());
  }
}

async function replyMessage(replyToken, text, accessToken) {
  await replyMessages(replyToken, [{ type: "text", text }], accessToken);
}

// ============ Webhook ハンドラ ============

async function handleEvent(event, env) {
  // --- 適性診断の postback を最優先で処理 (既存の運勢判定と競合させない) ---
  if (event.type === "postback") {
    const data = event.postback?.data || "";
    if (data === "diag:start") {
      await replyMessages(event.replyToken, buildDiagnosisStartMessages(), env.LINE_CHANNEL_ACCESS_TOKEN);
      return;
    }
    const ans = parseDiagnosisData(data);
    if (ans) {
      const next = advanceDiagnosis(ans);
      if (next.done) {
        const displayName = await fetchDisplayName(event.source?.userId, env.LINE_CHANNEL_ACCESS_TOKEN);
        await replyMessages(event.replyToken, buildResultMessages(next.score, displayName), env.LINE_CHANNEL_ACCESS_TOKEN);
      } else {
        await replyMessages(event.replyToken, [buildQuestionMessage(next.q, next.score)], env.LINE_CHANNEL_ACCESS_TOKEN);
      }
    }
    return;
  }

  // follow (友だち追加) は何もしない。あいさつメッセージはLINE公式アカウント側の設定で送る。
  if (event.type !== "message" || event.message?.type !== "text") return;

  // --- 適性診断の開始トリガー (テキスト「診断」) ---
  if (isDiagnosisTrigger(event.message.text)) {
    await replyMessages(event.replyToken, buildDiagnosisStartMessages(), env.LINE_CHANNEL_ACCESS_TOKEN);
    return;
  }

  const birth = parseBirthDate(event.message.text);
  if (birth) {
    const { type } = fortuneFor(birth.year, birth.month, birth.day);
    const url = getPdfUrls(env)[type];
    await replyMessage(event.replyToken, buildResultText(type, url), env.LINE_CHANNEL_ACCESS_TOKEN);
  } else {
    await replyMessage(event.replyToken, GUIDE_TEXT, env.LINE_CHANNEL_ACCESS_TOKEN);
  }
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "GET") {
      const pathname = new URL(request.url).pathname;

      // 短縮URLのクリック数確認 (/s/番号/count) → {"clicks": 数値}
      const cm = pathname.match(/^\/s\/([1-9])\/count$/);
      if (cm && CLICK_COUNT_KEYS[cm[1]]) {
        const clicks = await getClickCount(env, CLICK_COUNT_KEYS[cm[1]]);
        return Response.json({ clicks });
      }

      // 短縮URL (/s/番号) → 外部ページへリダイレクト (クリック数を計数)
      const sm = pathname.match(/^\/s\/([1-9])$/);
      if (sm && SHORT_LINK_REDIRECTS[sm[1]]) {
        const counting = incrementClickCount(env, CLICK_COUNT_KEYS[sm[1]]);
        if (ctx && typeof ctx.waitUntil === "function") {
          ctx.waitUntil(counting);
        } else {
          await counting;
        }
        return Response.redirect(SHORT_LINK_REDIRECTS[sm[1]], 302);
      }

      // 短いURL (/f/番号) → 実PDFへリダイレクト
      const m = pathname.match(/^\/f\/([1-6])$/);
      if (m && PDF_REDIRECTS[m[1]]) {
        return Response.redirect(PDF_REDIRECTS[m[1]], 302);
      }
      return new Response("OK", { status: 200 });
    }

    const bodyText = await request.text();
    const signature = request.headers.get("x-line-signature");
    const ok = await verifySignature(bodyText, signature, env.LINE_CHANNEL_SECRET);
    if (!ok) {
      return new Response("Invalid signature", { status: 401 });
    }

    let payload;
    try {
      payload = JSON.parse(bodyText);
    } catch {
      return new Response("Bad Request", { status: 400 });
    }

    const events = Array.isArray(payload.events) ? payload.events : [];
    // 返信を待たせずに 200 を返し、処理はバックグラウンドで続ける
    ctx.waitUntil(Promise.all(events.map((e) => handleEvent(e, env))));
    return new Response("OK", { status: 200 });
  },
};
