/** Reading tables out of code (src/scan/tables.mjs), one test per way of writing them. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readTables } from "../src/scan/tables.mjs";
import { withoutComments } from "../src/scan/text.mjs";

const read = (files) => readTables(Object.entries(files).map(([path, text]) => ({ path, text, code: withoutComments(path, text) })));
/** Short form of a field: "name type flags >table.field". */
const short = (f) => [f.name, f.type ?? "-", f.pk && "pk", f.unique && "unique", f.nullable && "null", f.ref && `>${f.ref.table}.${f.ref.field}`].filter(Boolean).join(" ");
const database = (sql, more = {}) => ({ path: "app.sqlite", sql, behind: false, ...more });
const shape = (r) => Object.fromEntries(r.tables.map((t) => [t.name, t.fields.map(short)]));

test("SQL: migrations of several files, PostgreSQL and SQL Server spelling, undone parts left out", () => {
  const r = read({
    "db/001_users.sql": `-- first\nCREATE TABLE IF NOT EXISTS public."users" (id BIGSERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE, tags text[], at timestamp with time zone DEFAULT now());\nCREATE TYPE mood AS ENUM ('a');`,
    "db/002_orders.up.sql": `CREATE TABLE orders (id uuid PRIMARY KEY, user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE, old int);\nALTER TABLE ONLY public.orders DROP COLUMN old;\nALTER TABLE users RENAME COLUMN at TO created_at;\nCREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS one_open ON orders USING btree (user_id) WHERE id IS NULL;`,
    "db/002_orders.down.sql": `DROP TABLE orders;`,
    "db/003.sql": `CREATE TABLE [dbo].[Log] ([Id] INT IDENTITY(1,1) NOT NULL PRIMARY KEY, [Text] NVARCHAR(MAX) NULL)\nGO\n-- +goose Down\nDROP TABLE users;`,
  });
  assert.deepEqual(shape(r), {
    users: ["id bigserial pk", "email text unique", "tags text[] null", "created_at timestamp with time zone null"],
    orders: ["id uuid pk", "user_id bigint >users.id"],
    Log: ["Id int pk", "Text nvarchar(MAX) null"],
  });
  assert.equal(r.tables[1].file, "db/002_orders.up.sql");
  assert.deepEqual(r.tables[1].indexes.map((x) => !!x.unique), [false]); // unique only for some rows
});

test("SQL inside other languages; commented and unfinished ones do not count", () => {
  const r = read({
    "a.py": `db.execute("""\nCREATE TABLE IF NOT EXISTS notes (\n  id INTEGER PRIMARY KEY AUTOINCREMENT,\n  body TEXT NOT NULL\n)""")\n# CREATE TABLE ghost (id int)\ndb.execute("ALTER TABLE notes ADD COLUMN pinned INTEGER")\n`,
    "b.cs": `cmd.CommandText = @"CREATE TABLE ""Runs"" (""Id"" INTEGER PRIMARY KEY, Path TEXT)";\n`,
    "c.js": "db.exec('CREATE TABLE tags (' +\n  'id int, ' +\n  'name varchar(20))');\ndb.exec(`CREATE TABLE ${name} (id int)`);\n",
  });
  assert.deepEqual(shape(r), { notes: ["id integer pk", "body text", "pinned integer null"], Runs: ["Id integer pk", "Path text null"], tags: ["id int null", "name varchar(20) null"] });
  assert.match(r.notes.join(), /1 CREATE TABLE inside code could not be read/);
});

test("Prisma", () => {
  const r = read({ "prisma/schema.prisma": `datasource db {\n  provider = "postgresql"\n}\nenum Role {\n  ADMIN\n  USER\n}\nmodel User {\n  id    Int    @id @default(autoincrement())\n  email String @unique // login\n  role  Role   @default(USER)\n  posts Post[]\n  @@map("users")\n}\nmodel Post {\n  id       Int   @id\n  authorId Int?\n  author   User? @relation(fields: [authorId], references: [id], onDelete: Cascade)\n  tags     String[]\n  @@index([authorId, id])\n}` });
  assert.deepEqual(shape(r), { User: ["id Int pk", "email String unique", "role enum(ADMIN, USER)"], Post: ["id Int pk", "authorId Int null >User.id", "tags String[]"] });
  assert.equal(r.engine, "PostgreSQL");
});

test("Rails and Diesel schema files", () => {
  const r = read({
    "db/schema.rb": `ActiveRecord::Schema[7.1].define(version: 1) do\n  create_table "users", force: :cascade do |t|\n    t.string "email", limit: 50, null: false\n    t.index ["email"], name: "x", unique: true\n  end\n  create_table "posts", id: :uuid do |t|\n    t.bigint "user_id"\n    t.text "body"\n  end\n  add_foreign_key "posts", "users"\nend`,
    "src/schema.rs": `diesel::table! {\n    logs (id) {\n        id -> Int4,\n        body -> Nullable<Text>,\n    }\n}`,
  });
  assert.deepEqual(shape(r), { users: ["id bigint pk", "email string(50)"], posts: ["id uuid pk", "user_id bigint null >users.id", "body text null"], logs: ["id Int4 pk", "body Text null"] });
});

test("Laravel and Knex migrations, applied in order and without their down part", () => {
  const r = read({
    "database/migrations/2024_01_users.php": `<?php\nreturn new class extends Migration {\n  public function up(): void {\n    Schema::create('users', function (Blueprint $table) {\n      $table->id();\n      $table->string('email', 100)->unique();\n      // $table->string('ghost');\n      $table->enum('role', ['a', 'b'])->default('a');\n      $table->timestamps();\n    });\n  }\n  public function down(): void { Schema::dropIfExists('users'); }\n};`,
    "database/migrations/2024_02_posts.php": `<?php\nSchema::create('posts', function ($table) {\n  $table->uuid('id')->primary();\n  $table->foreignId('user_id')->nullable()->constrained()->cascadeOnDelete();\n  $table->unsignedBigInteger('editor');\n  $table->foreign('editor')->references('id')->on('users');\n  $table->unique(['user_id', 'editor']);\n});\nSchema::table('users', function (Blueprint $table) {\n  $table->dropColumn('role');\n  $table->renameColumn('email', 'mail');\n  $table->boolean('active');\n});`,
    "migrations/1.js": "exports.up = (knex) => knex.schema.createTable('jobs', (t) => {\n  t.increments('id')\n  t.string('kind').notNullable()\n  t.integer('post').references('id').inTable('posts')\n})\nexports.down = (knex) => knex.schema.dropTable('jobs')\n",
  });
  assert.deepEqual(shape(r), {
    users: ["id bigint pk", "mail string(100) unique", "created_at timestamp null", "updated_at timestamp null", "active boolean"],
    posts: ["id uuid pk", "user_id bigint null >users.id", "editor unsignedBigInteger >users.id"],
    jobs: ["id increments pk", "kind string", "post integer >posts.id"],
  });
  assert.deepEqual(r.tables[1].indexes, [{ fields: ["user_id", "editor"], unique: true }]);
});

test("Django: abstract parents, references by name, and what it adds by itself", () => {
  const r = read({ "shop/models.py": `from django.db import models\n\nclass Base(models.Model):\n    created = models.DateTimeField(auto_now_add=True)\n\n    class Meta:\n        abstract = True\n\nclass Customer(Base):\n    name = models.CharField(\n        "Full name",\n        max_length=80,\n    )\n\n    def save(self):\n        x = models.CharField()\n\nclass Order(Base):\n    customer = models.ForeignKey("shop.Customer", on_delete=models.CASCADE, null=True)\n    total = models.DecimalField(max_digits=8, decimal_places=2)\n    tags = models.ManyToManyField("Tag")\n    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)\n` });
  assert.deepEqual(shape(r), { Customer: ["id Auto pk", "created DateTime", "name Char(80)"], Order: ["id Auto pk", "created DateTime", "customer ForeignKey null >Customer.id", "total Decimal(8,2)", "owner ForeignKey"] });
  assert.match(r.tables[1].fields.at(-1).note, /Points at User, which the scan did not find/);
  assert.match(r.notes.join(), /1 ManyToManyField/);
});

test("SQLAlchemy in both styles, SQLModel and Table()", () => {
  const r = read({
    "m.py": `from sqlalchemy import Column, Integer, String, ForeignKey, Table\nfrom sqlalchemy.orm import Mapped, mapped_column, relationship\n\nclass User(Base):\n    __tablename__ = "users"\n    id = Column(Integer, primary_key=True)\n    name = Column("full_name", String(50), nullable=False, unique=True)\n    posts = relationship("Post")\n\nclass Post(Base):\n    __tablename__ = "posts"\n    id: Mapped[int] = mapped_column(primary_key=True)\n    title: Mapped[str]\n    user_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))\n    author: Mapped["User"] = relationship(back_populates="posts")\n\nlinks = Table(\n    "links", metadata,\n    Column("a", Integer, ForeignKey("posts.id")),\n)\n`,
    "h.py": `from sqlmodel import SQLModel, Field\n\nclass Hero(SQLModel, table=True):\n    id: int | None = Field(default=None, primary_key=True)\n    name: str = Field(index=True)\n    team_id: int | None = Field(default=None, foreign_key="users.id")\n\nclass HeroIn(SQLModel):\n    name: str\n`,
  });
  assert.deepEqual(shape(r), { users: ["id Integer pk", "full_name String(50) unique"], posts: ["id int pk", "title str", "user_id int null >users.id"], hero: ["id int pk", "name str", "team_id int null >users.id"], links: ["a Integer null >posts.id"] });
});

test("EF Core: classes behind DbSet, with inherited columns", () => {
  const r = read({
    "Db.cs": `public class Db : DbContext {\n  public DbSet<Order> Orders { get; set; }\n  public DbSet<User> Users => Set<User>();\n  public DbSet<Gone> Gone { get; set; }\n  protected override void OnModelCreating(ModelBuilder modelBuilder) { }\n}`,
    "Models.cs": `public abstract class Entity { public Guid Id { get; set; } }\npublic class User : Entity {\n  [MaxLength(50)] public string Name { get; set; } = "";\n  public List<Order> Orders { get; set; }\n}\npublic class Order : Entity {\n  public Guid BuyerId { get; set; }\n  public User Buyer { get; set; }\n  public DateTime? Paid { get; set; }\n  [NotMapped] public bool IsPaid { get; set; }\n}`,
  });
  assert.deepEqual(shape(r), { Orders: ["Id Guid pk", "BuyerId Guid >Users.Id", "Paid DateTime null"], Users: ["Id Guid pk", "Name string(50)"] });
  assert.match(r.notes.join(), /class Gone is not in this code/);
  assert.match(r.notes.join(), /OnModelCreating/);
});

test("TypeORM, Drizzle, JPA, Mongoose and Sequelize", () => {
  const r = read({
    "user.entity.ts": `import { Entity } from 'typeorm';\n@Entity('users')\nexport class User {\n  @PrimaryGeneratedColumn('uuid')\n  id: string;\n\n  @Column({ type: 'varchar', length: 40, nullable: true })\n  name: string | null;\n\n  @OneToMany(() => Photo, (p) => p.user)\n  photos: Photo[];\n\n  greet() { return 1; }\n}\n@Entity()\nexport class Photo {\n  @PrimaryGeneratedColumn() id: number;\n  @ManyToOne(() => User, (u) => u.photos)\n  @JoinColumn({ name: 'user_id' })\n  user: User;\n}`,
    "schema.ts": `import { pgTable, serial, varchar, integer } from 'drizzle-orm/pg-core';\nexport const teams = pgTable('teams', { id: serial('id').primaryKey(), name: varchar('name', { length: 30 }).notNull().unique() });\nexport const members = pgTable('members', { teamId: integer('team_id').references(() => teams.id) });`,
    "Car.java": `@Entity\n@Table(name = "cars")\npublic class Car {\n  @Id @GeneratedValue(strategy = GenerationType.IDENTITY)\n  private Long id;\n  @Column(name = "plate_no", length = 9, nullable = false, unique = true)\n  private String plate;\n  @ManyToOne\n  private Garage garage;\n  @Transient private int x;\n}`,
    "cat.js": `const mongoose = require('mongoose');\nconst catSchema = new mongoose.Schema({ name: { type: String, required: true }, lives: Number, owner: { type: mongoose.Schema.Types.ObjectId, ref: 'Dog' } });\nmodule.exports = mongoose.model('Cat', catSchema);`,
    "dog.js": `const Dog = sequelize.define('Dog', { name: { type: DataTypes.STRING(20), allowNull: false }, age: DataTypes.INTEGER });`,
  });
  assert.deepEqual(shape(r), {
    teams: ["id serial pk", "name varchar(30) unique"], members: ["team_id integer null >teams.id"],
    users: ["id uuid pk", "name varchar(40) null"], Photo: ["id number pk", "user_id uuid null >users.id"],
    cars: ["id Long pk", "plate_no String(9) unique", "garage_id - null"],
    Cat: ["_id ObjectId pk", "name String", "lives Number null", "owner ObjectId null >Dog.id"], Dog: ["id INTEGER pk", "name STRING(20)", "age INTEGER null"],
  });
});

test("the same table in a schema and in a migration counts once; what cannot be read is said", () => {
  const r = read({ "prisma/schema.prisma": "model User {\n  id Int @id\n}", "prisma/migrations/1/migration.sql": `CREATE TABLE "User" ("id" SERIAL NOT NULL, CONSTRAINT "User_pkey" PRIMARY KEY ("id"));`, "m.go": "type A struct {\n  ID uint `gorm:\"primaryKey\"`\n}" });
  assert.deepEqual(Object.keys(shape(r)), ["User"]);
  assert.equal(r.tables[0].how, "Prisma schema");
  assert.match(r.notes.join(), /1 table is defined in more than one place/);
  assert.match(r.notes.join(), /GORM models \(Go\) were found in 1 file/);
});

test("odd input does not stop it", () => {
  const nasty = ["CREATE TABLE a (", "model X {", "Schema::create('x', function ($t) {", "class A(models.Model):\n    x = models.CharField(", "@Entity()\nclass X {\n @Column(", "'", '"""', "`", "table! {", "pgTable('a', {", "create_table \"x\" do |t|"];
  for (const ext of [".sql", ".py", ".ts", ".php", ".cs", ".rb", ".rs", ".prisma", ".java"]) for (const s of nasty) read({ [`x${ext}`]: `django drizzle-orm sqlalchemy\n${s}` });
});

test("a SQLite database: its tables when the code has none, without what tools and SQLite keep for themselves", () => {
  const r = readTables([], [database([
    'CREATE TABLE "migrations" ("id" integer primary key, "migration" varchar)',
    'CREATE TABLE "users" ("id" integer primary key autoincrement not null, "email" varchar not null, "school_id" integer, foreign key("school_id") references "schools"("id"))',
    'CREATE UNIQUE INDEX "users_email_unique" on "users" ("email")',
    "CREATE TABLE schools (id INTEGER PRIMARY KEY, owner REFERENCES users, twice AS (id * 2))",
    "CREATE VIRTUAL TABLE notes USING fts5(body)", "CREATE TABLE 'notes_data'(id INTEGER PRIMARY KEY, block BLOB)",
  ])]);
  assert.deepEqual(shape(r), { users: ["id integer pk", "email varchar unique", "school_id integer null >schools.id"], schools: ["id integer pk", "owner integer null >users.id", "twice - null"] });
  assert.equal(r.engine, "SQLite");
  assert.deepEqual(r.notes, []);
});

test("a SQLite database next to code: the code counts, and leftovers are named but not drawn", () => {
  const files = [{ path: "db.sql", text: "CREATE TABLE users (id int, name text); CREATE TABLE posts (id int); CREATE TABLE tags (id int);" }].map((f) => ({ ...f, code: f.text }));
  const old = readTables(files, [database(["CREATE TABLE users (id int)", "CREATE TABLE posts (id int)", "CREATE TABLE old_badges (id int)"])]);
  assert.deepEqual(old.tables.map((t) => t.name), ["users", "posts", "tags"]);
  assert.equal(old.tables[0].fields.length, 2);
  assert.match(old.notes.join(), /1 table that the code does not define: old_badges/);
  // The code defines only a small part of it, so the database says more.
  const most = readTables(files, [database(["CREATE TABLE users (id int)", "CREATE TABLE a (id int)", "CREATE TABLE b (id int)"])]);
  assert.deepEqual(most.tables.map((t) => t.name), ["users", "posts", "tags", "a", "b"]);
  // Nothing in common: another database, such as a file with reference data.
  const other = readTables(files, [database(["CREATE TABLE metadata (key text)", "CREATE TABLE locations (address text)"])]);
  assert.deepEqual(other.tables.map((t) => t.name), ["users", "posts", "tags"]);
  assert.match(other.notes.join(), /app\.sqlite has no table in common with the code.*metadata, locations/);
  const bad = readTables(files, [database(null), database(["CREATE TABLE users (id int)"], { path: "live.db", behind: true })]);
  assert.match(bad.notes.join(), /app\.sqlite could not be read.*live\.db has changes/);
});
