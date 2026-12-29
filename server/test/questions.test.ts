import assert from "node:assert/strict";
import { test } from "node:test";
import { findQuestions } from "../src/chat/questions.ts";

const questions: Record<string, string[]> = {
  status: ["is my order ready", "Is it ready?", "ready?", "is my print ready yet", "when will my order be ready", "when can i collect it", "order status", "status of my order", "how long will it take",
    "how much time", "kab milega", "order kab tak ready hoga", "ho gaya kya", "ho gya kya?", "print ho gaya kya", "mera order ready hai kya", "kitna time lagega", "kitni der lagegi", "where is my order", "mera order kahan hai",
    "is my ordr redy", "is my order raedy", "are my prints done", "kab tak milega bhaiya", "has my file been printed", "xerox ho gaya"],
  prices: ["what is the price", "rate kya hai", "colour kitne ka hai", "how much for colour?", "how much is one page", "price list", "whats the cost per page", "charges?", "ek page kitne ka hai", "kitna paisa lagega", "kitna lagega",
    "prise kya hai", "pirce of colour print", "what are your rates", "b&w ka rate"],
  hours: ["what time do you open", "when do you close", "are you open now", "is the shop open", "shop timing", "opening hours", "timings kya hai", "dukan kab khulti hai", "kab tak khula hai", "kitne baje band hota hai", "are you open on sunday",
    "till when are you open", "shop kab band hoga", "timming?", "how long are you open today", "aaj khula hai kya"],
  address: ["where is the shop", "where are you", "shop address", "adress please", "send location", "shop kahan hai", "dukan kidhar hai", "aap kahan ho", "where is your shop located", "how do i get directions"],
  papers: ["do you have A3 paper", "glossy paper hai kya", "which papers do you have", "photo paper available?", "bond paper", "is a5 possible", "paper size?", "thick paper milega", "what paper do you use"],
};
test("common questions are found, also in Hinglish and with small typos", () => {
  const wrong = Object.entries(questions).flatMap(([topic, texts]) => texts.map((text) => [text, topic, findQuestions(text).join()]).filter(([, want, got]) => want !== got));
  assert.deepEqual(wrong, []);
  assert.deepEqual(findQuestions("what is the price and where is the shop"), ["prices", "address"]);
});

test("other messages are not taken for a question", () => {
  const others = ["", "hello", "yes", "cancel", "thanks", "ok done", "1-3 colour, rest black", "print me the pdf coloured 10 pages", "print me all the pages and front page should be coloured", "all black, 2 copies, both sides", "change", "I want to change the pages",
    "who won the match", "what is your name", "tell me a joke", "do you sell pens", "my email address is a@b.c", "send it to my email", "I paid", "payment ho gaya", "older file", "open the pdf", "when I open the file it is blank", "close the app",
    "can you do my homework", "are you a bot", "I am ready", "make it nice", "leave out 5", "1 se 5 rangeen, baaki sab simple", "page 3 kahan hai", "print my question paper", "this is my exam paper", "A4", "x".repeat(9000)];
  assert.deepEqual(others.filter((text) => findQuestions(text).length).map((text) => `${text}: ${findQuestions(text)}`), []);
});
