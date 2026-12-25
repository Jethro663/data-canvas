import { BROWSER, e, erd, n, source, table } from "./shared.mjs";

export default {
  id: "event-driven",
  title: "Event-driven",
  tagline: "Say what happened. Let the others decide what to do about it.",
  idea: `When an order comes in, the email must go out, the warehouse must pack, and the statistics must count. If Orders calls all three, Orders must know all three, and wait for them, and change each time a fourth one joins.

Turn it around. Orders announces a **fact**: "order 42 was placed". It doesn't know who is listening. A **broker** passes the event to everybody who signed up.

Compare it with example 4. A *job* says "**do this**" to one worker. An *event* says "**this happened**" to anyone who cares.`,

  board: {
    nodes: [
      n("browser", "client", "Browser", [0, 0, 140, 60]),
      n("orders", "service", "Orders", [0, 130, 140, 70]),
      n("db", "database", "Orders database", [0, 270, 140, 110], "orders + outbox"),
      n("relay", "service", "Relay", [270, 290, 170, 70], "empties the outbox"),
      n("broker", "queue", "Event broker", [40, 450, 380, 60], "keeps a copy for each listener"),
      n("email", "service", "Email", [0, 590, 140, 70]),
      n("warehouse", "service", "Warehouse", [160, 590, 140, 70]),
      n("stats", "service", "Statistics", [320, 590, 140, 70]),
    ],
    edges: [
      e("order", "browser>orders", "bt", "POST /orders"),
      e("save", "orders>db", "bt", "order + event"),
      e("read", "relay>db", "lr", "new events?"),
      e("publish", "relay>broker", "bt", "OrderPlaced"),
      e("to1", "broker>email", "bt"),
      e("to2", "broker>warehouse", "bt"),
      e("to3", "broker>stats", "bt"),
    ],
  },
  parts: {
    browser: BROWSER,
    orders: "Saves the order and writes the event next to it. It doesn't know that Email, Warehouse or Statistics exist.",
    db: "Has an extra table, the **outbox**. The order and its event are saved in one transaction, so you never get one without the other.",
    relay: "A small loop: read new events from the outbox, hand them to the broker, mark them as sent. If it crashes in between, it sends one twice. That is allowed.",
    broker: "Remembers who listens to what, and keeps each event until that listener has said “got it”. Examples are RabbitMQ, Kafka and Azure Service Bus.",
    email: "Listens for `OrderPlaced` and sends the confirmation.",
    warehouse: "Listens for `OrderPlaced` and prints a packing list. It keeps what it needs in its own tables.",
    stats: "Listens and counts. If it is down all night, no customer notices.",
  },

  walks: [
    {
      title: "One order, three listeners",
      steps: [
        { at: ["browser", "order", "orders"], text: "The customer orders." },
        { at: ["orders", "save", "db"], text: "Orders saves the order and the event `OrderPlaced` in **one transaction**, then answers the customer." },
        { at: ["relay", "read", "db"], text: "The relay finds the new event in the outbox." },
        { at: ["relay", "publish", "broker"], text: "It hands the event to the broker and marks it as sent." },
        { at: ["broker", "to1", "to2", "to3", "email", "warehouse", "stats"], text: "The broker gives each listener its own copy. They work at the same time, each at its own speed." },
        { at: ["stats", "to3", "broker"], text: "Next month you add a fourth listener, for loyalty points. Orders is **not touched**. That is the prize." },
      ],
    },
    {
      title: "The same event comes twice",
      trouble: true,
      steps: [
        { at: ["relay", "publish", "broker"], text: "The relay sends the event and crashes before it can mark it as sent. After the restart it sends it **again**." },
        { at: ["broker", "to2", "warehouse"], text: "The warehouse gets `OrderPlaced` for order 42 twice. Without care, it packs two boxes." },
        { at: ["warehouse"], text: "So every event has an **id**. The warehouse saves that id in the same transaction as its packing list." },
        { at: ["warehouse", "to2", "broker"], text: "The second time, the id is already there. It does nothing and says “got it”." },
        { at: ["broker"], text: "Events can also arrive in the **wrong order**: “cancelled” before “placed”. A listener must be able to live with that, too." },
      ],
    },
    {
      title: "Where is my order?",
      trouble: true,
      steps: [
        { at: ["orders", "db"], text: "The customer has ordered and looks at the page “My parcels” right away." },
        { at: ["warehouse"], text: "That page belongs to the warehouse, and the warehouse is five seconds behind. It says: no parcels. The customer panics." },
        { at: ["broker", "to2", "warehouse"], text: "Nothing is broken. This is **eventual consistency**: everybody will agree, but not at the same moment." },
        { at: ["browser", "orders"], text: "So design for it. Say “we are preparing your parcel” instead of “no parcels”. And whatever must be true right now belongs in one transaction, not in an event." },
      ],
    },
  ],

  flow: {
    title: "What a listener does with an event",
    nodes: [
      n("start", "actor", "Event arrives", [90, 0, 160, 50]),
      n("seen", "decision", "Seen this id before?", [80, 100, 180, 120]),
      n("skip", "box", "Do nothing. Say “got it”.", [320, 125, 140, 70]),
      n("work", "box", "In one transaction: do the work and save the id", [80, 270, 180, 90]),
      n("ok", "decision", "Did it work?", [80, 410, 180, 110]),
      n("ack", "box", "Say “got it”", [320, 435, 140, 60]),
      n("many", "decision", "Failed too often?", [80, 570, 180, 110]),
      n("dead", "box", "Put it aside. Tell a person.", [320, 590, 140, 70]),
      n("wait", "box", "Wait, then try again", [90, 730, 160, 60]),
    ],
    edges: [
      e("f1", "start>seen", "bt"), e("f2", "seen>skip", "rl", "yes"), e("f3", "seen>work", "bt", "no"), e("f4", "work>ok", "bt"),
      e("f5", "ok>ack", "rl", "yes"), e("f6", "ok>many", "bt", "no"), e("f7", "many>dead", "rl", "yes"), e("f8", "many>wait", "bt", "no"),
    ],
  },

  code: {
    title: "Announce safely, listen safely",
    text: `// Orders: the order and the event, or neither
await db.transaction(async (tx) => {
  const order = await insertOrder(tx, cart)
  await tx.insert('outbox', {
    id: uuid(),
    type: 'OrderPlaced',
    version: 1,                         // the shape will change one day
    payload: { orderId: order.id, items: order.items },
  })
})

// Warehouse: twice is the same as once
broker.on('OrderPlaced', async (event) => {
  await db.transaction(async (tx) => {
    const isNew = await tx.insertIfMissing('processed_events', { id: event.id })
    if (!isNew) return
    await tx.insert('packing_lists', { orderId: event.payload.orderId })
  })
  await event.ack()                     // “got it”, only after the commit
})`,
  },

  erd: erd("Outbox and listener tables", [
    table("orders", [0, 0], ["id bigint pk", "status varchar(20)", "total_cents int"], "In the Orders database"),
    table("outbox", [290, 0], ["id char(36) pk | Goes along with the event, so listeners can spot a repeat.", "type varchar(100)", "version int", "payload json", "created_at datetime", "sent_at datetime null | Empty means: the relay still has to send it."], "In the Orders database"),
    table("processed_events", [0, 230], ["id char(36) pk | The primary key is what refuses the second copy.", "processed_at datetime"], "In each listener's database"),
    table("packing_lists", [290, 230], ["id bigint pk", "order_id bigint | An id only: the orders table is in another database.", "status varchar(20)"], "In the Warehouse database"),
  ]),

  use: ["Several parts must react to the same fact, and the list of them keeps growing.", "The reactions may come a little later.", "You already run background jobs well. This is the same skill, times three."],
  avoid: ["One part simply needs an answer from another. Then call it.", "Everything must be true at the same moment. Then use one transaction.", "There is one listener and there will only ever be one. That is a job, see example 4."],
  breaks: [
    { what: "Nobody knows what happens.", fix: "The flow is no longer written down in any one place. Put an order's id, the *correlation id*, on every event and log line, and keep a list of who listens to what." },
    { what: "An event is really a command in disguise.", fix: "If Orders breaks when Email doesn't react, it wasn't an event. Then send a command, and call it one." },
    { what: "The event changes shape.", fix: "Add fields, never rename or remove them. For a real break, publish a version 2 next to version 1 until the last listener has moved." },
  ],
  check: [
    { q: "Why write the event to an outbox table? Why not send it straight to the broker?", a: "The database and the broker can't share a transaction. If you crash between the two, you have an order nobody heard of, or an event about an order that doesn't exist." },
    { q: "\"SendEmail\" or \"OrderPlaced\": which one is an event?", a: "OrderPlaced. It is a fact in the past tense. SendEmail tells somebody what to do, so it is a command." },
  ],
  sources: [
    source("What do you mean by “Event-Driven”?", "Martin Fowler", "https://www.martinfowler.com/articles/201701-event-driven.html", "Four different things that people call event-driven, and the danger of losing sight of the flow."),
    source("Event-driven architecture style", "Microsoft, Azure Architecture Center", "https://learn.microsoft.com/azure/architecture/guide/architecture-styles/event-driven", "With and without a coordinator, benefits, challenges."),
    source("Transactional outbox", "Chris Richardson, microservices.io", "https://microservices.io/patterns/data/transactional-outbox", "The outbox table and its relay."),
    source("Idempotent consumer", "Chris Richardson, microservices.io", "https://microservices.io/patterns/communication-style/idempotent-consumer.html", "How a listener handles the same event twice."),
    source("Designing Data-Intensive Applications, 2nd edition", "Martin Kleppmann and Chris Riccomini, O'Reilly", "https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/", "The deep book on logs, streams and consistency. Worth the money when you get this far.", "book"),
  ],
};
