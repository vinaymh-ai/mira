'use strict';
/*
 * Small Hindi / Hinglish / English lexicon.
 *
 * Search works across languages by mapping every word to a "concept key":
 * "baat", "bola", "discussed" and "talked" all become `talk`. A question asked
 * in Hindi can then find a memory captured in English, and the reverse.
 * Everything is stored by phonetic key (see text.js) so spelling variants match.
 */
const { hk } = require('./text');

const keySet = (...w) => new Set(w.flat().flatMap((s) => s.split(/\s+/)).filter(Boolean).map(hk));

const STOP = keySet(
  // English
  'the a an and or but of to in on at for with by from about is are was were be been am i me my mine we us our you your',
  'he she him her his they them their it its this that these those did do does done have has had will would can could should',
  'what when where who whom which how why also just so then than there here not no yes if as up out into over some any all',
  'again please mira hey ok okay got get one thing things something anything stuff really very much more most'.split(' '),
  "i'll i'm i've i'd it's that's what's don't didn't".split(' '),
  // Hindi function words
  'ka ki ke ko se ne me men mein par pe hai hain h he tha thi ho hu hun hoon main mai maine mujhe mujhko mujhse mera meri mere',
  'hum humne hame hamein tum tu tumhe aap aapko apna apni apne vo voh woh wo ye yeh yah is us un in isko usko usne unhone',
  'unka unki unke uska uski uske aur ya to toh bhi hi na nahi nahin mat kya kab kaun kon kahan kaise kyun kyon kitna kitne',
  'kitni kisne kisko kuch koi sab bahut thoda abhi ab phir fir jab tab agar lekin magar kyunki tak liye wala wali wale vala',
  'raha rahi rahe gaya gayi gaye kar karna karni kiya hua hui hue ek tha jo ji haan han arre yaar matlab baare bare sath saath'.split(' '),
);

/** Words that are never a person's name, even when capitalised or in a name slot. */
const NOT_NAME = keySet(
  'client boss team manager sir madam maam landlord owner driver doctor teacher professor friend friends everyone someone anyone',
  'nobody people guys office college class home work him her them me us you it that this the my his their our mom-in-law',
  'usse unse mujhse humse tumse kisi kisise sab sabko sabse kuch koi uske unke iske inse isse khud apne aap',
  'monday tuesday wednesday thursday friday saturday sunday today tomorrow yesterday tonight morning evening night noon',
  'january february march april may june july august september october november december',
  'also and but then so because maybe idea reminder note okay yes no call text email message phone whatsapp slack zoom',
  'aaj kal parso subah shaam raat dopahar abhi phir fir aur lekin bank shop market metro bus cab auto train flight hr it'.split(' '),
);

const KINSHIP = keySet('amma appa mummy mumma papa mom mum dad maa nani dadi bhaiya didi chacha chachi');
const HONORIFIC = keySet('bhai bhaiya didi sir maam madam ji aunty uncle anna akka saab sahab');

/** Hindi words mapped to an English concept. */
const GLOSS_SRC = {
  talk: 'baat baatein baatcheet bola boli bole bolna bolo kaha kahi kehna bataya batayi batana charcha',
  meet: 'mila mili mile milna milne milenge milunga milungi mulakat mulaqat',
  send: 'bheja bheji bhejna bhejni bhejne bhej bhejunga bhejungi',
  give: 'diya di dena deni dene dunga dungi lautana',
  take: 'liya li lena leni lene lunga lungi',
  buy: 'kharida kharidi kharidna kharidni kharidne',
  make: 'banaya banayi banana banani banane bana banaunga banaungi',
  write: 'likha likhi likhna likhni likhne',
  study: 'padha padhi padhna padhni padhne padhai',
  idea: 'socha sochi sochna khayal khyal vichar',
  remember: 'yaad',
  money: 'paisa paise rupaye rupay rupaya rupees rupee rs',
  rent: 'kiraya kiraye',
  home: 'ghar',
  work: 'kaam',
  office: 'daftar',
  friend: 'dost yaar',
  food: 'khana khane',
  medicine: 'dawai dawa davai',
  book: 'kitab kitaab',
  exam: 'pariksha imtihan',
  wedding: 'shaadi shadi',
  birthday: 'janamdin',
  gift: 'tohfa uphaar',
  car: 'gaadi gadi',
  shop: 'dukan dukaan',
  promise: 'vada wada vaada',
  trip: 'safar yatra',
  holiday: 'chhutti chutti',
  salary: 'tankhwah',
  job: 'naukri',
  business: 'dhanda vyapar',
  problem: 'samasya dikkat pareshani',
  plan: 'yojana',
  meeting: 'baithak',
  order: 'mangwana mangana',
  come: 'aana aaya aayi aaunga aaungi',
  go: 'jana gaya jaunga jaungi',
  call: 'phone',
  important: 'zaroori zaruri jaruri',
  ticket: 'tikat',
  city: 'sheher shahar',
  station: 'isteshan',
};

/** English words that mean the same thing for search. */
const SYN_SRC = {
  talk: 'talk talked talks talking discuss discussed discussion spoke speak chat chatted said say says told tell mention mentioned conversation conversations',
  meet: 'meet met meeting meetings catchup',
  send: 'send sent share shared forward forwarded',
  give: 'give gave return returned',
  buy: 'buy bought purchase purchased',
  make: 'make made build built create created prepare prepared',
  idea: 'idea ideas thought thoughts concept',
  promise: 'promise promised promises commit committed commitment commitments owe owed owes',
  pay: 'pay paid payment',
  money: 'money cash',
  call: 'call called calls rang ring',
  remember: 'remember remembered recall',
  study: 'study studied studying',
  exam: 'exam exams test quiz',
  job: 'job role',
  trip: 'trip travel travelling traveling',
  birthday: 'birthday bday',
  home: 'home house',
  ticket: 'ticket tickets',
};

/** Light English stemmer, applied to keys. */
function stem(k) {
  if (k.length > 5 && k.endsWith('ing')) return k.slice(0, -3);
  if (k.length > 4 && k.endsWith('ed')) return k.slice(0, -2);
  if (k.length > 4 && k.endsWith('ies')) return k.slice(0, -3) + 'y';
  if (k.length > 3 && k.endsWith('s') && !k.endsWith('ss')) return k.slice(0, -1);
  return k;
}

const CONCEPT = new Map();
for (const [concept, words] of Object.entries(SYN_SRC)) {
  for (const w of words.split(' ')) { CONCEPT.set(hk(w), concept); CONCEPT.set(stem(hk(w)), concept); }
}
const HINDI_CONTENT = new Set();
for (const [concept, words] of Object.entries(GLOSS_SRC)) {
  for (const w of words.split(' ')) { CONCEPT.set(hk(w), concept); HINDI_CONTENT.add(hk(w)); }
}

/** Words that only mark Hindi, used to detect the language mix of an utterance. */
const HINDI_MARKERS = keySet(
  'ka ki ke ko se mein hai hain tha thi hu hun hoon main maine mujhe mera meri mere hum tum aap woh wo yeh kya kab kaun kahan',
  'kaise kyun kitna kisne kisko kuch koi sab bahut thoda abhi phir fir agar lekin magar kyunki tak liye wala wali raha rahi',
  'gaya gayi karna karni kiya hua hui nahi nahin haan aur toh bhi aaj kal parso subah shaam raat dopahar baje tarikh hafte',
  'mahine din pehle baad agle pichle yaad dila doon dena dungi dunga karunga karungi theek accha achha matlab'.split(' '),
);

const WEAK_CONCEPTS = new Set(['talk', 'remember', 'idea', 'promise', 'meet']);
/** Concepts that name a thing (good topic tags), as opposed to an action. */
const NOUN_CONCEPTS = new Set(['money', 'rent', 'home', 'office', 'food', 'medicine', 'book', 'exam', 'wedding', 'birthday', 'gift', 'car', 'shop', 'trip', 'holiday', 'salary', 'job', 'business', 'ticket', 'city', 'station', 'meeting', 'friend']);

function concept(k) {
  return CONCEPT.get(k) || CONCEPT.get(stem(k)) || stem(k);
}

/** Search keys for a list of tokens: stop words dropped, everything mapped to concepts. */
function keysOf(toks) {
  const out = new Set();
  for (const t of toks) {
    if (t.sep || t.k.length < 2 || STOP.has(t.k)) continue;
    out.add(concept(t.k));
  }
  return [...out];
}

/** 'en', 'hinglish' or 'hi' from the share of Hindi words. */
function languageMix(toks, hadDevanagari) {
  const words = toks.filter((t) => !t.sep);
  if (!words.length) return 'en';
  if (hadDevanagari) return 'hi';
  const hindi = words.filter((t) => HINDI_MARKERS.has(t.k) || HINDI_CONTENT.has(t.k)).length;
  const share = hindi / words.length;
  if (share >= 0.6) return 'hi';
  return share >= 0.15 || hindi >= 3 ? 'hinglish' : 'en';
}

module.exports = { STOP, NOT_NAME, KINSHIP, HONORIFIC, HINDI_MARKERS, WEAK_CONCEPTS, NOUN_CONCEPTS, concept, stem, keysOf, languageMix, keySet };
