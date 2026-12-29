// Finds common questions in what a student types, in English and Hinglish. Fixed
// rules, no outside service. If no rule fits clearly, there is no question.
import { oneTypo } from "./read.ts";

export type Topic = "status" | "prices" | "hours" | "address" | "papers";

const known = ["ready", "status", "order", "price", "prices", "charge", "charges", "address", "location", "timing", "timings", "collect"];
/** Real words that are one letter away from a known one. */
const different = new Set("older prince prime pride change changes changed reads tiring taming border".split(" "));
const spellings: Record<string, string> = { redy: "ready", reddy: "ready", rdy: "ready", oder: "order", odr: "order", ordr: "order", adress: "address", addres: "address", adres: "address", tym: "time", gya: "gaya", gyi: "gaya", gai: "gaya", hogaya: "ho gaya", hogya: "ho gaya", kha: "kahan", kaha: "kahan", kahaan: "kahan", dukaan: "dukan", rs: "rate", kitni: "kitna", kitne: "kitna", prise: "price", wen: "when", hw: "how" };

const thing = "(?:order|print|prints|printout|printouts|pages|copies|file|pdf|document|it|xerox)";
const shop = "(?:shop|store|dukan|you|u|centre|center|place)";
const open = "(?:open|opens|opening|close|closes|closed|closing|khula|khuli|khulta|khulti|khulega|khulegi|kholte|band)";
const fileWord = /\b(file|pdf|doc|document|link|page|app|image|photo)\b/;

function topicsIn(text: string): Topic[] {
  const has = (pattern: string) => new RegExp(`\\b(?:${pattern})\\b`).test(text);
  const topics: Topic[] = [];
  const hours = !fileWord.test(text) && (has("timings?|(?:working|opening|shop|store|office|business) (?:hours|time)")
    || has(`(?:when|what time|how long|how late|till when|until when|kab|kitna baje|kis time|aaj|kal|today|tomorrow|now|abhi|sunday|saturday|holiday) .*${open}`)
    || has(`(?:is|are|will|do|does) (?:the |your |ur )?${shop} (?:be )?(?:still )?${open}`) || has(`${shop} .*${open} (?:hai|h|hota|hoti|hogi|hoga|kya|now|today)`)
    || has(`${open} (?:now|today|abhi|on sunday|on saturday)`));
  const order = has("order|print|prints|printout|printouts|xerox|copies|pdf|file|document");
  if (has("ready kya|is (?:it|this) (?:ready|done|printed|finished)|(?:order|print) status|status of|track")
    || has(`(?:is|are|has|have|will|when) .*${thing} .*(?:ready|done|finished|printed|completed?|status)`)
    || has("(?:order|print|prints|printout|printouts|xerox|copies) (?:is |are )?(?:ready|ho gaya|hua|hui|nikla|mila)")
    || /^(?:is |it |its |it is )?(?:ready|status|ho gaya|ho gaya kya|kya ho gaya|ready hai|ready h|ready hai kya|ready ho gaya|ready ho gaya kya)$/.test(text)
    || (!hours && (has("kab (?:tak )?(?:milega|milegi|milenge|mil|ready|hoga|ho jayega|aau|aaun|lena|lene|collect)|(?:milega|ready hoga|ho jayega) kab")
    || has("when (?:can|should|do|will) i (?:come|collect|get|pick|take)|when will (?:it|i)")
    || has("how (?:long|much time|much longer)|kitna (?:time|der|samay)") && !has(open)
    || (order && has("where is|where are|kahan"))))) topics.push("status");
  if (has("prices?|rates?|rate list|cost|costs|charges?|daam|kimat|keemat|bhav|kitna ka|kitna ki|kitna mein|kitna paisa|kitna paise|kitna rupay|kitna rupaye|kitna rupees|kitna lagega|kitna lagta|kitna hua")
    || (has("how much") && !has("how much (?:time|longer)"))) topics.push("prices");
  if (hours) topics.push("hours");
  if (!has("email|e mail|mail|web|website|ip") && (has("address|location|directions") || has(`where (?:is|are|r) (?:the |your |ur )?(?:${shop}|print shop|xerox shop)`)
    || has("(?:shop|store|dukan) .*(?:kahan|kidhar)|(?:kahan|kidhar) .*(?:shop|store|dukan)|kahan aana|kidhar aana|kahan ho|kidhar ho"))) topics.push("address");
  // "Paper" alone can be a question paper to print, so it needs the form of a question.
  if (has("a3|a5|glossy|(?:photo|bond|legal|letter|chart|thick|card|special|sticker) (?:paper|size|sheets?)|card ?stock|cardstock|thick card|paper (?:sizes?|types?|kinds?|quality)|(?:types?|kinds?|sizes?) of papers?")
    || has("(?:which|what|any other|other|different|kaunsa|kaun sa|konsa|kaise) papers?") || has("papers? (?:hai kya|available|milega|milta hai)")) topics.push("papers");
  return topics;
}

export function findQuestions(text: string): Topic[] {
  const words = text.slice(0, 500).normalize("NFKC").toLowerCase().replace(/['’`]/g, "").match(/a[35]\b|[\p{L}\p{M}]+/gu) ?? [];
  return topicsIn(words.map((word) => {
    if (Object.hasOwn(spellings, word)) return spellings[word]!;
    if (word.length < 5 || known.includes(word) || different.has(word)) return word;
    return known.find((good) => good[0] === word[0] && oneTypo(word, good)) ?? word;
  }).join(" "));
}
