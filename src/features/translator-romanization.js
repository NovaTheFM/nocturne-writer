const GEORGIAN_MAP = {
  'ა':'a','ბ':'b','გ':'g','დ':'d','ე':'e','ვ':'v','ზ':'z','თ':'t','ი':'i',
  'კ':'k','ლ':'l','მ':'m','ნ':'n','ო':'o','პ':'p','ჟ':'zh','რ':'r','ს':'s',
  'ტ':'t','უ':'u','ფ':'p','ქ':'k','ღ':'gh','ყ':'q','შ':'sh','ჩ':'ch','ც':'ts',
  'ძ':'dz','წ':'ts','ჭ':'ch','ხ':'kh','ჯ':'j','ჰ':'h'
};

function translitGeorgian(str) {
  return Array.from(str).map(ch => GEORGIAN_MAP[ch] !== undefined ? GEORGIAN_MAP[ch] : ch).join('');
}

const GREEK_BASE_MAP = {
  'α':'a','β':'b','γ':'g','δ':'d','ε':'e','ζ':'z','η':'e','θ':'th','ι':'i',
  'κ':'k','λ':'l','μ':'m','ν':'n','ξ':'x','ο':'o','π':'p','ρ':'r','σ':'s',
  'ς':'s','τ':'t','υ':'y','φ':'ph','χ':'ch','ψ':'ps','ω':'o',
  'Α':'A','Β':'B','Γ':'G','Δ':'D','Ε':'E','Ζ':'Z','Η':'E','Θ':'Th','Ι':'I',
  'Κ':'K','Λ':'L','Μ':'M','Ν':'N','Ξ':'X','Ο':'O','Π':'P','Ρ':'R','Σ':'S',
  'Τ':'T','Υ':'Y','Φ':'Ph','Χ':'Ch','Ψ':'Ps','Ω':'O'
};

function translitGreek(str) {
  if (!str) return '';

  return str.split(/(\s+)/).map(token => {
    if (/^\s+$/.test(token)) return token;
    const nfd = token.normalize('NFD');
    const hasRoughBreathing = nfd.includes('\u0314');

    let stripped = nfd.replace(/[\u0300-\u036f]/g, '');

    stripped = stripped
      .replace(/ΟΥ/g, 'Ou').replace(/ου/g, 'ou')
      .replace(/ΑΥ/g, 'Au').replace(/αυ/g, 'au')
      .replace(/ΕΥ/g, 'Eu').replace(/ευ/g, 'eu')
      .replace(/ΑΙ/g, 'Ai').replace(/αι/g, 'ai')
      .replace(/ΕΙ/g, 'Ei').replace(/ει/g, 'ei')
      .replace(/ΟΙ/g, 'Oi').replace(/οι/g, 'oi')
      .replace(/γγ/g, 'ng').replace(/γκ/g, 'nk')
      .replace(/γξ/g, 'nx').replace(/γχ/g, 'nch');
    let latin = Array.from(stripped).map(ch => GREEK_BASE_MAP[ch] !== undefined ? GREEK_BASE_MAP[ch] : ch).join('');
    if (hasRoughBreathing && /^[aeiouyAEIOUY]/.test(latin)) {
      const isUpper = /^[A-Z]/.test(latin);
      latin = (isUpper ? 'H' : 'h') + latin.toLowerCase();
    }
    return latin;
  }).join('');
}

const DEV_VOWELS = {
  'अ':'a','आ':'a','इ':'i','ई':'i','उ':'u','ऊ':'u','ऋ':'ri','ॠ':'ri',
  'ऌ':'li','ए':'e','ऐ':'ai','ओ':'o','औ':'au','अं':'am','अः':'ah'
};
const DEV_CONSONANTS = {
  'क':'k','ख':'kh','ग':'g','घ':'gh','ङ':'ng',
  'च':'ch','छ':'chh','ज':'j','झ':'jh','ञ':'ny',
  'ट':'t','ठ':'th','ड':'d','ढ':'dh','ण':'n',
  'त':'t','थ':'th','द':'d','ध':'dh','न':'n',
  'प':'p','फ':'ph','ब':'b','भ':'bh','म':'m',
  'य':'y','र':'r','ल':'l','ळ':'l','व':'v',
  'श':'sh','ष':'sh','स':'s','ह':'h',
  'क़':'q','ख़':'kh','ग़':'gh','ज़':'z','ड़':'r','ढ़':'rh','फ़':'f'
};
const DEV_MATRAS = {
  'ा':'a','ि':'i','ी':'i','ु':'u','ू':'u','ृ':'ri','ॄ':'ri',
  'े':'e','ै':'ai','ो':'o','ौ':'au','ॅ':'e','ॉ':'o'
};

function translitDevanagari(str) {
  if (!str) return '';
  const chars = Array.from(str);
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const next = chars[i + 1];
    if (DEV_VOWELS[ch] !== undefined) {
      out += DEV_VOWELS[ch];
    } else if (DEV_CONSONANTS[ch] !== undefined) {
      const base = DEV_CONSONANTS[ch];
      if (next === '्') {
        out += base;
        i++; // consume virama
      } else if (next && DEV_MATRAS[next] !== undefined) {
        out += base + DEV_MATRAS[next];
        i++; // consume matra
      } else {
        out += base + 'a';
      }
    } else if (DEV_MATRAS[ch] !== undefined) {
      out += DEV_MATRAS[ch];
    } else if (ch === 'ं' || ch === 'ँ') {
      out += 'm';
    } else if (ch === 'ः') {
      out += 'h';
    } else if (ch === '्' || ch === 'ऽ' || ch === '़') {

    } else {
      out += ch;
    }
  }
  return out;
}

const ARMENIAN_MAP = {
  'ա':'a','բ':'b','գ':'g','դ':'d','ե':'e','զ':'z','է':'e','ը':'y','թ':'t',
  'ժ':'zh','ի':'i','լ':'l','խ':'kh','ծ':'ts','կ':'k','հ':'h','ձ':'dz','ղ':'gh',
  'ճ':'ch','մ':'m','յ':'y','ն':'n','շ':'sh','ո':'o','չ':'ch','պ':'p','ջ':'j',
  'ռ':'r','ս':'s','վ':'v','տ':'t','ր':'r','ց':'ts','ւ':'v','փ':'p','ք':'k',
  'օ':'o','ֆ':'f','և':'ev'
};

function translitArmenian(str) {
  return Array.from(str.toLowerCase()).map(ch => ARMENIAN_MAP[ch] !== undefined ? ARMENIAN_MAP[ch] : ch).join('');
}

const CYRILLIC_MAP = {
  'а':'a','б':'b','в':'v','г':'h','ґ':'g','д':'d','е':'e','є':'ye','ё':'yo',
  'ж':'zh','з':'z','и':'y','і':'i','ї':'yi','й':'y','к':'k','л':'l','м':'m',
  'н':'n','о':'o','п':'p','р':'r','с':'s','т':'t','у':'u','ў':'u','ф':'f',
  'х':'kh','ц':'ts','ч':'ch','ш':'sh','щ':'shch','ъ':'','ы':'y','ь':'',
  'э':'e','ю':'yu','я':'ya','ә':'a','ғ':'gh','қ':'q','ң':'ng','ө':'o',
  'ұ':'u','ү':'u','һ':'h','ђ':'dj','ј':'j','љ':'lj','њ':'nj','ћ':'c','џ':'dz'
};

function translitCyrillic(str) {
  return Array.from(str.toLowerCase()).map(ch => CYRILLIC_MAP[ch] !== undefined ? CYRILLIC_MAP[ch] : ch).join('');
}

const ARABIC_MAP = {
  'ا':'a','أ':'a','إ':'i','آ':'aa','ب':'b','ت':'t','ث':'th','ج':'j','ح':'h',
  'خ':'kh','د':'d','ذ':'dh','ر':'r','ز':'z','س':'s','ش':'sh','ص':'s','ض':'d',
  'ط':'t','ظ':'z','ع':'a','غ':'gh','ف':'f','ق':'q','ك':'k','ک':'k','گ':'g',
  'ل':'l','م':'m','ن':'n','ه':'h','ة':'a','و':'w','ي':'y','ى':'a','ئ':'y',
  'پ':'p','چ':'ch','ژ':'zh','ی':'y','ء':'','َ':'a','ُ':'u','ِ':'i','ّ':'','ْ':''
};
const HEBREW_MAP = {
  'א':'a','ב':'v','ג':'g','ד':'d','ה':'h','ו':'o','ז':'z','ח':'ch','ט':'t',
  'י':'y','כ':'kh','ך':'kh','ל':'l','מ':'m','ם':'m','נ':'n','ן':'n','ס':'s',
  'ע':'a','פ':'f','ף':'f','צ':'ts','ץ':'ts','ק':'k','ר':'r','ש':'sh','ת':'t'
};

const KO_INITIALS = ['g','kk','n','d','tt','r','m','b','pp','s','ss','','j','jj','ch','k','t','p','h'];
const KO_MEDIALS = ['a','ae','ya','yae','eo','e','yeo','ye','o','wa','wae','oe','yo','u','wo','we','wi','yu','eu','ui','i'];
const KO_FINALS = ['','k','k','k','n','n','n','t','l','k','m','p','l','l','p','l','m','p','p','t','t','ng','t','t','k','t','p','t'];

function translitKorean(str) {
  let out = '';
  for (const ch of str) {
    const code = ch.charCodeAt(0);
    if (code >= 0xAC00 && code <= 0xD7A3) {
      const offset = code - 0xAC00;
      const initIdx = Math.floor(offset / 588);
      const medIdx = Math.floor((offset % 588) / 28);
      const finIdx = offset % 28;
      out += KO_INITIALS[initIdx] + KO_MEDIALS[medIdx] + KO_FINALS[finIdx];
    } else {
      out += ch;
    }
  }
  return out;
}

function stripDiacritics(str) {
  if (!str) return '';
  return str
    .replace(/þ/g, 'th').replace(/Þ/g, 'Th')
    .replace(/ð/g, 'd').replace(/Ð/g, 'D')
    .replace(/æ/g, 'ae').replace(/Æ/g, 'Ae')
    .replace(/œ/g, 'oe').replace(/Œ/g, 'Oe')
    .replace(/ß/g, 'ss')
    .replace(/ø/g, 'o').replace(/Ø/g, 'O')
    .replace(/ł/g, 'l').replace(/Ł/g, 'L')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .replace(/ħ/g, 'h').replace(/Ħ/g, 'H')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
}

const scripts = [
  [/\p{Script=Georgian}/u, translitGeorgian],
  [/\p{Script=Greek}/u, translitGreek],
  [/\p{Script=Devanagari}/u, translitDevanagari],
  [/\p{Script=Armenian}/u, translitArmenian],
  [/\p{Script=Cyrillic}/u, translitCyrillic],
  [/\p{Script=Hangul}/u, translitKorean],
  [/\p{Script=Arabic}/u, text => [...text.replace(/\p{M}/gu, '')].map(char => ARABIC_MAP[char] ?? char).join('')],
  [/\p{Script=Hebrew}/u, text => [...text.replace(/\p{M}/gu, '')].map(char => HEBREW_MAP[char] ?? char).join('')],
];

function hasNonLatinLetters(text) {
  return [...text.matchAll(/\p{L}/gu)].some(match => !/\p{Script=Latin}/u.test(match[0]));
}

export function displayTranslation(text, romanized = '', ascii = true) {
  if (!hasNonLatinLetters(text)) return ascii ? stripDiacritics(text) : text;
  const candidate = (romanized && !hasNonLatinLetters(romanized))
    ? romanized
    : scripts.reduce((value, [pattern, convert]) => pattern.test(value) ? convert(value) : value, text.normalize('NFC'));
  if (!candidate.trim() || hasNonLatinLetters(candidate)) return text;
  return ascii ? stripDiacritics(candidate) : candidate;
}
