// Arabic text helpers: entity decoding, HTML stripping, normalization and
// light tokenization for comparing headlines across outlets.

const NAMED = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", laquo: "«", raquo: "»",
  hellip: "…", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", zwnj: "‌",
};

export function decodeEntities(text) {
  return String(text ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    }
    return NAMED[code.toLowerCase()] ?? m;
  });
}

// Feed descriptions are untrusted HTML. We keep plain text only.
export function plainText(html, max = 600) {
  const text = decodeEntities(
    String(html ?? "")
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/<[^>]*>/g, " ") // entity-encoded tags decode into tags; strip again
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return (space > max * 0.6 ? cut.slice(0, space) : cut) + "…";
}

const DIGITS = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9" };

export function normalize(text) {
  return String(text ?? "")
    .normalize("NFKC")
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/[٠-٩]/g, (d) => DIGITS[d])
    .toLowerCase();
}

const STOP = new Set(
  `في من على الي عن مع ان او ما لا لم لن قد هذا هذه ذلك تلك التي الذي الذين اللذين كان كانت يكون تكون بعد قبل عند حتي منذ خلال بين ضد عبر حول اي كل غير بعض او ثم لكن بل اذا اذ حيث لدي له لها لهم انه انها هو هي هم نحن انت كما وقد وكان وفي ومن وعلي والي وعن ومع وان ولا ولم فيه فيها منه منها عليه عليها اليوم امس غدا يوم الخميس الجمعه السبت الاحد الاثنين الثلاثاء الاربعاء قال قالت اعلن اعلنت يعلن تعلن وفق بحسب حسب جديد جديده عاجل فيديو صور شاهد تقرير اخبار خبر`.split(/\s+/),
);

const PREFIXES = ["وبال", "وال", "بال", "فال", "كال", "لل", "ال"];

export function stem(token) {
  let t = token;
  for (const p of PREFIXES) {
    if (t.startsWith(p) && t.length - p.length >= 3) {
      t = t.slice(p.length);
      break;
    }
  }
  if (t.length >= 5 && (t.startsWith("و") || t.startsWith("ف"))) t = t.slice(1);
  if (t.length >= 6 && /(ات|ون|ين|هم)$/.test(t)) t = t.slice(0, -2);
  else {
    // «نوعها» reads as «نوعه», «جنيهًا» as «جنيه», «عربيًا» as «عربي»
    // (normalize strips the tanween and leaves a bare alif).
    if (t.length >= 5 && /ها$/.test(t)) t = t.slice(0, -1);
    else if (t.length >= 4 && /ا$/.test(t)) t = t.slice(0, -1);
    if (t.length >= 5 && /ه$/.test(t)) t = t.slice(0, -1);
  }
  return t;
}

export function tokens(text) {
  return normalize(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => (t.length >= 2 || /^\d+$/.test(t)) && !STOP.has(t))
    .map((t) => (/^\d+$/.test(t) ? t : stem(t)))
    .filter((t) => (t.length >= 2 || /^\d+$/.test(t)) && !STOP.has(t));
}
