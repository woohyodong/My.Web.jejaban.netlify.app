const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createHash } = require("node:crypto");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const rows = JSON.parse(read("data/bible_db.json")).Bible;
const plan = JSON.parse(read("bible-read/data.json"));
const catalog = vm.runInNewContext(read("bible-read/goodtv-chapters.js") + "\nGOODTV_CHAPTERS");
const chapters = Map.groupBy(rows, (row) => row.short_label + row.chapter);

test("개역개정 절 번호와 합절 범위를 보존한다", () => {
  assert.equal(chapters.size, 1189);
  assert.equal(rows.length, 31088);
  for (const [key, verses] of chapters) {
    let next = 1;
    for (const verse of verses) {
      // 개역개정 행 24:6의 사본 안내 뒤에는 8절이 이어진다.
      if (key === "행24" && next === 7) next = 8;
      assert.equal(verse.paragraph, next, key);
      assert.ok(verse.sentence.trim(), key);
      const end = verse.paragraphEnd ?? verse.paragraph;
      assert.ok(Number.isInteger(end) && end >= next, key);
      next = end + 1;
    }
  }
});

test("42주 읽기표는 성경 각 장을 정확히 한 번 배정한다", () => {
  assert.equal(plan.weeks.length, 42);
  const visited = new Set();
  let dayNumber = 0;
  for (const week of plan.weeks) {
    assert.equal(week.days.length, 7);
    for (const day of week.days) {
      assert.equal(day.entry, ++dayNumber);
      for (const token of day.readings) {
        const match = /^([가-힣]+)(?:(\d+)(?:~(\d+))?)?$/.exec(token);
        assert.ok(match, token);
        const [, name, start, end] = match;
        const last = end ?? start ?? catalog[chapters.get(name + "1")[0].book].starts.length;
        for (let ch = Number(start ?? 1); ch <= Number(last); ch++) {
          const key = name + ch;
          assert.ok(chapters.has(key) && !visited.has(key), key);
          visited.add(key);
        }
      }
    }
  }
  assert.equal(visited.size, chapters.size);
});

test("모든 장에 실제 영상 범위 안의 시작과 끝이 있다", () => {
  assert.equal(Object.keys(catalog).length, 66);
  const ids = new Set(Object.values(catalog).map((book) => book.video));
  assert.equal(ids.size, 66);
  for (const [key, [row]] of chapters) {
    const book = catalog[row.book];
    const start = book.starts[row.chapter - 1];
    const end = book.starts[row.chapter] ?? book.duration;
    assert.match(book.video, /^[\w-]{11}$/);
    assert.ok(Number.isInteger(start) && start >= 0 && start < end && end <= book.duration, key);
  }
});

test("검수한 개역개정의 장·절과 본문이 모두 일치한다", () => {
  const hash = createHash("sha256");
  for (const verse of rows) {
    const body = verse.sentence.replace(/<[^>]+>/g, "").replace(/[^\p{L}\p{N}]/gu, "");
    const parts = [verse.book, verse.chapter, verse.paragraph, verse.paragraphEnd ?? verse.paragraph, body];
    hash.update(parts.join("|") + "\n");
  }
  // 2026-12-06 대한성서공회 개역개정과 대조. 문장부호·공백·소제목은 제외한다.
  assert.equal(hash.digest("hex"), "a787f9df2d257aa55ab1539e44b54a427b9c920764b2074d4400697782110a8c");
});
