/**
 * The architecture examples of the Library, in learning order. The numbers in
 * the app come from this order.
 *
 * All of them build the same small online shop, so what differs between two
 * examples is the architecture and nothing else.
 *
 * To add one: copy a file in this folder, write it in your own words, draw your
 * own diagrams, link where the facts come from, and list it here. The shape of
 * a lesson is in index.d.mts, and tests/library.test.mjs checks each one.
 */
import backgroundJobs from "./background-jobs.mjs";
import cacheAside from "./cache-aside.mjs";
import cqrs from "./cqrs.mjs";
import eventDriven from "./event-driven.mjs";
import layers from "./layers.mjs";
import microservices from "./microservices.mjs";
import modularMonolith from "./modular-monolith.mjs";
import signIn from "./sign-in.mjs";

/** The three parts of the list. The order is a lesson too: most apps never need the last part. */
export const STAGES = [
  { title: "Start here", note: "Begin with 1. Move to 2 when the code gets crowded. Most apps can stop there.", lessons: [layers, modularMonolith] },
  { title: "Add when it hurts", note: "Each of these solves one problem. Add it when you have that problem, inside either of the first two.", lessons: [cacheAside, backgroundJobs, signIn] },
  { title: "Only with a good reason", note: "Real tools for real size, and real extra work. Learn how they work, so that you can say no with confidence.", lessons: [eventDriven, microservices, cqrs] },
];
export const LESSONS = STAGES.flatMap((s) => s.lessons);
