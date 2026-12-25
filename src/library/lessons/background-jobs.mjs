import { BROWSER, e, erd, n, source, table } from "./shared.mjs";

export default {
  id: "background-jobs",
  title: "Background jobs with a queue",
  tagline: "Answer the customer now. Do the slow work after.",
  idea: `Sending the confirmation email takes two seconds, and sometimes the email company is down. Why should the customer wait for that?

So the shop writes a **note** saying "send email for order 42", puts it in a **queue**, and answers at once. A separate program, the **worker**, picks up the notes one by one and does the work.

If it fails, the note is still there and the worker tries again. That gives you the one rule of this pattern: **a job can run twice, so running twice must do no harm.**`,

  board: {
    nodes: [
      n("browser", "client", "Browser", [0, 0, 160, 60]),
      n("web", "service", "The shop", [0, 140, 160, 80], "answers fast"),
      n("db", "database", "Database", [0, 330, 160, 130], "orders, and the queue as a table"),
      n("worker", "service", "Worker", [290, 330, 170, 80], "does the slow work"),
      n("mail", "external", "Email company", [290, 140, 170, 80]),
      n("dead", "queue", "Failed jobs", [290, 510, 170, 60], "a person looks here"),
    ],
    edges: [
      e("order", "browser>web", "bt", "POST /orders"),
      e("save", "web>db", "bt", "order + job"),
      e("take", "worker>db", "lr", "take a job"),
      e("send", "worker>mail", "tb", "send"),
      e("giveup", "worker>dead", "bt", "gave up"),
    ],
  },
  parts: {
    browser: BROWSER,
    web: "Saves the order and the job together, then answers. It never talks to the email company.",
    db: "Holds the orders and the queue. A table is enough to begin with. A separate broker, such as RabbitMQ or Amazon SQS, comes later if you need it.",
    worker: "A second program with the same code base. It loops: take a job, do it, mark it done. Need more speed? Start more workers.",
    mail: "Somebody else's computer. It will be slow or down at some point. Plan for it.",
    dead: "Jobs that failed too often. In books this is the *dead-letter queue*. It is only useful if somebody gets a message when it isn't empty.",
  },

  walks: [
    {
      title: "Order now, email later",
      steps: [
        { at: ["browser", "order", "web"], text: "The customer orders." },
        { at: ["web", "save", "db"], text: "The shop saves the order **and** the job in one transaction. So there is never an order without its email job." },
        { at: ["web", "order", "browser"], text: "It answers right away. The customer is done and happy." },
        { at: ["worker", "take", "db"], text: "A moment later the worker takes the job and marks it as *running*, so no other worker grabs it." },
        { at: ["worker", "send", "mail"], text: "It sends the email. Two seconds, and nobody is waiting." },
        { at: ["worker", "take", "db"], text: "It marks the job as *done*." },
      ],
    },
    {
      title: "The email company is down",
      trouble: true,
      steps: [
        { at: ["worker", "send", "mail"], text: "The worker tries to send. No answer. Without a **time limit** it would wait here forever, so it has one." },
        { at: ["worker", "take", "db"], text: "The job goes back with a note: try again in 1 minute. Then 2, then 4, plus a little randomness. This is called **backoff**." },
        { at: ["db"], text: "Why wait longer each time? If a thousand jobs hammer a sick server, it never gets well." },
        { at: ["worker", "giveup", "dead"], text: "After, say, 8 tries the job moves to the failed jobs, and **a person is told**. Retrying forever only hides the problem." },
        { at: ["browser", "web", "db"], text: "And the shop? It never noticed. Orders kept coming in the whole time. That is what you paid for." },
      ],
    },
    {
      title: "The worker dies halfway",
      trouble: true,
      steps: [
        { at: ["worker", "send", "mail"], text: "The worker sends the email. It works." },
        { at: ["worker"], text: "Then somebody trips over the power cable, **before** the job is marked as done." },
        { at: ["db", "take", "worker"], text: "The job still says *running*. After five minutes that claim expires, and another worker takes it." },
        { at: ["worker", "send", "mail"], text: "It would send the email again. So it sends the **job's id** along, and an email company that supports this (an *idempotency key*) ignores the second one." },
        { at: ["worker"], text: "No such support? Then decide which is worse: two emails or none. For an email, two is fine. For charging a card it is not, so choose a payment company that takes such keys." },
      ],
    },
  ],

  flow: {
    title: "What the worker does, forever",
    nodes: [
      n("take", "box", "Take the next job", [90, 0, 160, 60]),
      n("done", "decision", "Done already?", [90, 110, 160, 110]),
      n("skip", "box", "Skip it, mark done", [320, 130, 140, 70]),
      n("work", "box", "Do the work, with a time limit", [90, 270, 160, 70]),
      n("ok", "decision", "Did it work?", [90, 390, 160, 110]),
      n("mark", "box", "Mark done", [320, 410, 140, 70]),
      n("many", "decision", "Tried 8 times?", [90, 550, 160, 110]),
      n("dead", "box", "Failed jobs. Tell a person.", [320, 570, 140, 70]),
      n("wait", "box", "Put it back, wait longer than last time", [80, 710, 180, 80]),
    ],
    edges: [
      e("f1", "take>done", "bt"), e("f2", "done>skip", "rl", "yes"), e("f3", "done>work", "bt", "no"), e("f4", "work>ok", "bt"),
      e("f5", "ok>mark", "rl", "yes"), e("f6", "ok>many", "bt", "no"), e("f7", "many>dead", "rl", "yes"), e("f8", "many>wait", "bt", "no"),
    ],
  },

  code: {
    title: "Taking a job without fighting over it",
    text: `-- Runs in one short transaction (MySQL 8 or PostgreSQL).
-- SKIP LOCKED: if another worker holds a row, take the next one.
SELECT id, kind, payload, attempts
  FROM jobs
 WHERE status IN ('waiting', 'running')
   AND run_at <= NOW()
 ORDER BY run_at
 LIMIT 1
   FOR UPDATE SKIP LOCKED;

-- Claim it for five minutes. If this worker dies, run_at passes
-- and the job is free again. No clean-up program needed.
UPDATE jobs
   SET status = 'running', attempts = attempts + 1,
       run_at = <five minutes from now>
 WHERE id = ?;

-- Commit. Then do the work, outside the transaction.
-- Worked:          status = 'done'
-- Failed:          status = 'waiting', run_at = later
-- Taken 8 times already?  status = 'failed', and tell a person.
-- Check that before the work, so a job that kills its worker stops too.`,
  },

  erd: erd("Queue table", [
    table("orders", [0, 0], ["id bigint pk", "status varchar(20)", "total_cents int"]),
    table("jobs", [290, 0], [
      "id bigint pk | Send it along as the idempotency key.", "kind varchar(50)", "payload json | Small: ids, not whole records. The worker reads the current data itself.", "status varchar(20) | waiting, running, done or failed", "attempts int",
      "run_at datetime | Not before this time. It is also when a claim expires.", "last_error text null", "created_at datetime",
    ]),
  ]),

  use: ["Something is slow and the customer doesn't need the result right now: email, invoices, thumbnails, reports.", "You depend on somebody else's server.", "Work comes in bursts, and you would rather have a line than a crash."],
  avoid: ["The customer needs the answer on this screen. Then just do it.", "It takes a few milliseconds and can't fail on its own. A queue would be a moving part with no job."],
  breaks: [
    { what: "Jobs run twice.", fix: "They will. Ask of every job: what happens if this runs again? Make the answer \"nothing\"." },
    { what: "The line grows and nobody sees it.", fix: "Watch the **age of the oldest job**. It says more than the number of jobs. Raise an alarm when it is older than your customers would accept." },
    { what: "One bad job blocks the rest.", fix: "A broken job that always crashes is called a *poison message*. Count the attempts and move it aside." },
  ],
  check: [
    { q: "Why save the job in the same transaction as the order?", a: "If they were saved apart, a crash in between would leave an order with no email, or an email for an order that doesn't exist." },
    { q: "Two workers, one queue. Are jobs still finished in the order they came in?", a: "Not for sure. Job 2 can finish before job 1. If the order matters, let one worker handle everything about the same customer or order." },
  ],
  sources: [
    source("Web-Queue-Worker architecture style", "Microsoft, Azure Architecture Center", "https://learn.microsoft.com/azure/architecture/guide/architecture-styles/web-queue-worker", "The same shape as here, with what to watch out for."),
    source("Competing Consumers pattern", "Microsoft, Azure Architecture Center", "https://learn.microsoft.com/azure/architecture/patterns/competing-consumers", "Several workers, order, duplicates and poison messages."),
    source("Addressing Cascading Failures, in Site Reliability Engineering", "Google", "https://sre.google/sre-book/addressing-cascading-failures/", "How to retry without making things worse. Free to read online."),
    source("Locking Reads", "MySQL Reference Manual", "https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html", "What SKIP LOCKED does, and that it is meant for tables used like a queue."),
  ],
};
