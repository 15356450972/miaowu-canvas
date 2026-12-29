import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

function load(path) {
    const source = readFileSync(new URL(`../src/${path}.ts`, import.meta.url), "utf8");
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const exports = {};
    vm.runInNewContext(outputText, { exports, require: (name) => load(name.replace("@/", "").replace("./", "lib/canvas/")) });
    return exports;
}

const { arrangeCanvasNodes } = load("lib/canvas/canvas-auto-layout");
const video = (id, x, y, groupId) => ({ id, title: id, type: "video", width: 360, height: 640, position: { x, y }, metadata: { groupId } });
const link = (fromNodeId, toNodeId) => ({ id: `${fromNodeId}-${toNodeId}`, fromNodeId, toNodeId });
const byPosition = (a, b) => a.position.y - b.position.y || a.position.x - b.position.x;

test("分镜按原来的四排整组移动，组内不折行，连线跨组且创建顺序打乱", () => {
    const rows = [12, 12, 12, 6].map((count, i) => {
        const id = `group-${i}`;
        const group = { id, type: "group", width: count * 400, height: 720, position: { x: i * 5, y: i * 900 } };
        const shots = Array.from({ length: count }, (_, j) => video(`${i}-${j}`, 24 + i * 5 + j * 400, i * 900 + 52 + (j % 2) * 5, id));
        return [group, ...shots];
    });
    const nodes = [...rows.flat().reverse(), { ...video("ref", -500, 0), type: "image" }];
    const edges = [link("0-11", "1-0"), link("1-11", "2-0"), link("2-11", "3-0"), link("ref", "3-0")];
    const arranged = arrangeCanvasNodes(nodes, 16 / 9, edges);
    assert.deepEqual(arranged.map((n) => n.id), nodes.map((n) => n.id));
    const groups = arranged.filter((n) => n.type === "group").sort(byPosition);
    for (const [i, group] of groups.entries()) {
        assert.equal(group.id, rows[i][0].id);
        if (i) assert.ok(group.position.y >= groups[i - 1].position.y + groups[i - 1].height);
        const members = arranged.filter((n) => n.metadata?.groupId === group.id).sort((a, b) => a.position.x - b.position.x);
        const expected = rows[i].slice(1);
        assert.deepEqual(members.map((n) => n.id), expected.map((n) => n.id));
        for (const [j, node] of members.entries()) {
            assert.equal(node.position.x - members[0].position.x, expected[j].position.x - expected[0].position.x);
            assert.equal(node.position.y - members[0].position.y, expected[j].position.y - expected[0].position.y);
        }
    }
    arrangeCanvasNodes(arranged, 16 / 9, edges).forEach((node, i) => assert.equal(node, arranged[i]));
});

test("单向串联按连线排，分叉、环路和无连线时保留画面阅读顺序", () => {
    const nodes = [video("c", 0, 800), video("b", 400, 0), video("a", 0, 8)];
    const order = (edges) => arrangeCanvasNodes(nodes, 1, edges).sort(byPosition).map((node) => node.id);
    assert.deepEqual(order([link("b", "a"), link("c", "b")]), ["c", "b", "a"]);
    assert.deepEqual(order([link("c", "a"), link("c", "b")]), ["a", "b", "c"]);
    assert.deepEqual(order([link("b", "a"), link("c", "a")]), ["a", "b", "c"]);
    assert.deepEqual(order([link("c", "a"), link("a", "c")]), ["a", "b", "c"]);
    assert.deepEqual(order([]), ["a", "b", "c"]);
});

test("未连线的分组按原画面排，外框略有交叠时不把上下两排并成一排", () => {
    const groups = [[0, 700], [940, 0], [20, 8]].map(([x, y], i) => ({
        id: String(i), type: "group", position: { x, y }, width: 880, height: 720,
    }));
    const [bottom, right, left] = arrangeCanvasNodes(groups);
    assert.equal(left.position.y, right.position.y);
    assert.ok(left.position.x + left.width < right.position.x);
    assert.ok(left.position.y + left.height < bottom.position.y);
});

test("同一位置批量导入时保留同类素材顺序，图片和视频仍独立分区", () => {
    const nodes = [video("v", 0, 0), { ...video("z", 0, 0), type: "image" }, { ...video("a", 0, 0), type: "image" }];
    const [v, z, a] = arrangeCanvasNodes(nodes);
    assert.ok(z.position.x + z.width < a.position.x);
    assert.ok(a.position.x + a.width < v.position.x);
});

test("跨组连线只交换整组顺序，组内不按类型拆开，重复整理不改变小数坐标", () => {
    const nodes = ["b", "a"].flatMap((id, i) => {
        const x = 100.1;
        const y = -2201.45 + i * 900;
        return [
            { id, type: "group", width: 900, height: 750, position: { x, y } },
            video(id + "1", x + 24, y + 52, id),
            { ...video(id + "2", x + 440.1, y + 52, id), type: "image" },
        ];
    });
    nodes.push({ ...video("ref", -500.34234, -2201.45), type: "image", width: 279.2312313 });
    const edges = [link("a2", "b1"), link("a", "b2")];
    const arranged = arrangeCanvasNodes(nodes, 1, edges);
    const [b, b1, b2, a, a1, a2] = arranged;
    assert.ok(a.position.y + a.height < b.position.y);
    assert.ok(a1.position.x < a2.position.x && b1.position.x < b2.position.x);
    arrangeCanvasNodes(arranged, 1, edges).forEach((node, i) => assert.equal(node, arranged[i]));
});

test("小视频放大后按原行数排开，组外框包住所有镜头，行内按连线排序", () => {
    const group = { id: "g", type: "group", width: 600, height: 924, position: { x: 0, y: 0 } };
    const nodes = [group, ...["b", "a", "c"].map((id, i) => ({
        ...video(id, 24 + (i % 2) * 300, 52 + Math.floor(i / 2) * 450, "g"), width: 225, height: 400,
    }))];
    const edges = [link("a", "b"), link("b", "c")];
    const [box, b, a, c] = arrangeCanvasNodes(nodes, 1, edges);
    assert.equal(a.width, 360);
    assert.equal(a.height, 640);
    assert.equal(a.position.y, b.position.y);
    assert.ok(a.position.x + a.width < b.position.x);
    assert.ok(b.position.y + b.height < c.position.y);
    assert.ok(box.width > b.position.x + b.width && box.height > c.position.y + c.height);
    assert.equal(nodes[1].width, 225);
});

const { applyUngroupSelection, remapCanvasMentions } = load("lib/canvas/canvas-node-geometry");

test("取消分组保留输入顺序，拆分分组引用并去掉重复连线", () => {
    const group = { id: "g", type: "group" };
    const target = { id: "c", type: "config", metadata: { composerContent: "画面 @[node:g]" } };
    const nodes = [group, video("a", 0, 0, "g"), video("b", 400, 0, "g"), target];
    const result = applyUngroupSelection(new Set(["g"]), nodes, [link("g", "c"), link("b", "c")], (id, items) => items.filter((node) => node.metadata?.groupId === id));
    assert.deepEqual(Array.from(result.connections, (edge) => edge.fromNodeId), ["a", "b"]);
    assert.equal(result.nodes.at(-1).metadata.composerContent, "画面 @[node:a]、@[node:b]");
    assert.equal(target.metadata.composerContent, "画面 @[node:g]");
});

test("粘贴更新两个编辑字段中的内部引用，保留外部引用", () => {
    const metadata = { prompt: "@[node:a] @[node:x]", composerContent: "@[node:a] @[node:a]" };
    const copy = remapCanvasMentions({ metadata }, new Map([["a", ["copy-a"]]]));
    assert.equal(copy.metadata.prompt, "@[node:copy-a] @[node:x]");
    assert.equal(copy.metadata.composerContent, "@[node:copy-a] @[node:copy-a]");
});
