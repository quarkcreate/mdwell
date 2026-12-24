// T19：撤销/重做粒度（node --test）
import test from "node:test";
import assert from "node:assert/strict";
import { EditorState } from "@codemirror/state";
import { history, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";

const makeState = () => EditorState.create({ doc: "", extensions: [history({ newGroupDelay: 0 })] });

const typeChar = (state, ch) =>
  state.update({
    changes: { from: state.doc.length, insert: ch },
    selection: { anchor: state.doc.length + ch.length },
    userEvent: "input.type",
  }).state;

const targetFor = (get, set) => ({
  get state() {
    return get();
  },
  dispatch(tr) {
    set(tr.state);
  },
});

test("连续输入 10 个字：undo 10 次回到原文，redo 10 次恢复", () => {
  let state = makeState();
  for (let i = 0; i < 10; i++) state = typeChar(state, String(i));
  assert.equal(state.doc.toString(), "0123456789");
  assert.equal(undoDepth(state), 10);

  const target = targetFor(
    () => state,
    (s) => {
      state = s;
    },
  );
  for (let i = 0; i < 10; i++) undo(target);
  assert.equal(state.doc.toString(), "");
  assert.equal(undoDepth(state), 0);
  assert.equal(redoDepth(state), 10);

  for (let i = 0; i < 10; i++) redo(target);
  assert.equal(state.doc.toString(), "0123456789");
  assert.equal(redoDepth(state), 0);
});

test("一次 IME 上屏只算一步（组合中间态不单独成步）", () => {
  let state = makeState();
  state = state.update({
    changes: { from: 0, insert: "n" },
    selection: { anchor: 1 },
    userEvent: "input.type.compose.start",
  }).state;
  state = state.update({
    changes: { from: 0, to: 1, insert: "ni" },
    selection: { anchor: 2 },
    userEvent: "input.type.compose",
  }).state;
  state = state.update({
    changes: { from: 0, to: 2, insert: "nih" },
    selection: { anchor: 3 },
    userEvent: "input.type.compose",
  }).state;
  state = state.update({
    changes: { from: 0, to: 3, insert: "你" },
    selection: { anchor: 1 },
    userEvent: "input.type.compose",
  }).state;
  assert.equal(state.doc.toString(), "你");
  assert.equal(undoDepth(state), 1);

  const target = targetFor(
    () => state,
    (s) => {
      state = s;
    },
  );
  undo(target);
  assert.equal(state.doc.toString(), "");
});

test("粘贴与删除选区各算一步", () => {
  let state = makeState();
  state = state.update({
    changes: { from: 0, insert: "abc" },
    selection: { anchor: 3 },
    userEvent: "input.paste",
  }).state;
  state = state.update({
    changes: { from: 0, to: 3, insert: "" },
    selection: { anchor: 0 },
    userEvent: "delete.selection",
  }).state;
  assert.equal(undoDepth(state), 2);
});

test("多标签各自的 EditorState 历史互不影响", () => {
  let a = makeState();
  let b = makeState();
  a = typeChar(a, "a");
  b = typeChar(b, "b");
  assert.equal(undoDepth(a), 1);
  assert.equal(undoDepth(b), 1);

  const targetB = targetFor(
    () => b,
    (s) => {
      b = s;
    },
  );
  undo(targetB);
  assert.equal(b.doc.toString(), "");
  // A 的历史不受影响
  assert.equal(a.doc.toString(), "a");
  assert.equal(undoDepth(a), 1);
});
