import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type Position } from "@/types/canvas";
import { getGroupWrapRect, GROUP_WRAP_PADDING, GROUP_WRAP_TOP_PADDING, nodeBounds } from "./canvas-node-geometry";
import { MEDIA_NODE_DISPLAY_EDGE, videoNodeSize } from "./canvas-node-size";

const GAP = 64;

// 按每排首个节点的水平中线分行，容许手动摆放时轻微错位或组框边缘相交。
function visualRows(nodes: CanvasNodeData[]) {
    const rows: CanvasNodeData[][] = [];
    let centerY = -Infinity;
    for (const node of [...nodes].sort((a, b) => a.position.y - b.position.y)) {
        if (node.position.y >= centerY) {
            rows.push([]);
            centerY = node.position.y + node.height / 2;
        }
        rows[rows.length - 1].push(node);
    }
    return rows.map((row) => row.sort((a, b) => a.position.x - b.position.x));
}

function parentGroup(node: CanvasNodeData, nodes: Map<string, CanvasNodeData>) {
    const id = node.metadata?.groupId;
    if (!id || node.type === CanvasNodeType.Group) return;
    const group = nodes.get(id);
    return group?.type === CanvasNodeType.Group ? group : undefined;
}

// 跨组连线只决定组的先后。多个不同的上游或下游可能只是素材引用，不推断镜头顺序。
function sequenceLinks(nodes: Map<string, CanvasNodeData>, connections: CanvasConnection[]) {
    const prev = new Map<string, string | null>();
    const next = new Map<string, string | null>();
    function add(map: typeof prev, id: string, other: string) {
        // 同两组间的多条线算一次，null 表示分叉或汇合。
        map.set(id, map.has(id) && map.get(id) !== other ? null : other);
    }
    for (const { fromNodeId, toNodeId } of connections) {
        let from = nodes.get(fromNodeId);
        let to = nodes.get(toNodeId);
        if (!from || !to) continue;
        const sourceGroup = parentGroup(from, nodes);
        const targetGroup = parentGroup(to, nodes);
        if (sourceGroup !== targetGroup) {
            from = sourceGroup ?? from;
            to = targetGroup ?? to;
        }
        if (from.type !== to.type || from.id === to.id) continue;
        add(next, from.id, to.id);
        add(prev, to.id, from.id);
    }
    return { prev, next };
}

function followChains(nodes: CanvasNodeData[], { prev, next }: ReturnType<typeof sequenceLinks>) {
    if (!next.size) return nodes;
    const indices = new Map(nodes.map((node, index) => [node.id, index]));
    const ordered = [...nodes];
    for (const node of nodes) {
        // 只从链头出发，环没有链头。按链上节点原来占据的位置回填，不挪动无关节点。
        if (prev.has(node.id) || !next.has(node.id)) continue;
        const chain: number[] = [];
        let id: string | null | undefined = node.id;
        while (id && prev.get(id) !== null) {
            chain.push(indices.get(id)!);
            id = next.get(id);
        }
        if (id !== undefined) continue;
        const slots = [...chain].sort((a, b) => a - b);
        slots.forEach((slot, i) => { ordered[slot] = nodes[chain[i]]; });
    }
    return ordered;
}

function gridRows(nodes: CanvasNodeData[], aspect: number) {
    const totalWidth = nodes.reduce((sum, node) => sum + node.width, 0);
    const totalHeight = nodes.reduce((sum, node) => sum + node.height, 0);
    const columns = Math.min(nodes.length, Math.max(1, Math.round(Math.sqrt(nodes.length * aspect * totalHeight / totalWidth))));
    return Array.from({ length: Math.ceil(nodes.length / columns) }, (_, i) => nodes.slice(i * columns, (i + 1) * columns));
}

function placeRows(rows: CanvasNodeData[][], origin: Position) {
    const widths: number[] = [];
    for (const row of rows) row.forEach((node, i) => { widths[i] = Math.max(widths[i] || 0, node.width); });
    let y = origin.y;
    return rows.flatMap((row) => {
        let x = origin.x;
        const top = y;
        return row.map((node, i) => {
            const position = { x, y: top };
            x += widths[i] + GAP;
            y = Math.max(y, top + node.height + GAP);
            return position.x === node.position.x && position.y === node.position.y ? node : { ...node, position };
        });
    });
}

function hasOverlap(nodes: CanvasNodeData[]) {
    const sorted = [...nodes].sort((a, b) => a.position.x - b.position.x);
    return sorted.some((a, i) => {
        for (let j = i + 1; j < sorted.length; j++) {
            const b = sorted[j];
            if (b.position.x >= a.position.x + a.width) break;
            if (b.position.y < a.position.y + a.height && a.position.y < b.position.y + b.height) return true;
        }
        return false;
    });
}

export function arrangeCanvasNodes(nodes: CanvasNodeData[], aspect = 16 / 9, connections: CanvasConnection[] = []) {
    if (!nodes.length) return nodes;
    const updated = new Map(nodes.map((node) => [node.id, node]));
    const links = sequenceLinks(updated, connections);
    const members = new Map<string, CanvasNodeData[]>();
    const blocks = new Map<string, CanvasNodeData[]>([CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio, CanvasNodeType.Text, CanvasNodeType.Config, CanvasNodeType.Group].map((type) => [type, []]));
    for (const node of nodes) {
        const group = parentGroup(node, updated);
        const map = group ? members : blocks;
        const key = group?.id ?? node.type;
        if (!map.has(key)) map.set(key, []);
        map.get(key)!.push(node);
        if (node.type === CanvasNodeType.Video) {
            const size = videoNodeSize(node.width, node.height, Math.max(MEDIA_NODE_DISPLAY_EDGE, node.width, node.height));
            if (node.width !== size.width || node.height !== size.height) updated.set(node.id, { ...node, ...size });
        }
    }

    // 先按原尺寸辨认行，再用放大后的视频和重新包裹的组计算实际占位。
    function arrange(block: CanvasNodeData[], origin: Position, insideGroup = false) {
        const rows = visualRows(block);
        const original = rows.flat();
        const ordered = followChains(original, links).map((node) => updated.get(node.id)!);
        if (!insideGroup && block[0].type !== CanvasNodeType.Group) return placeRows(gridRows(ordered, aspect), origin);
        if (insideGroup) {
            const placed = ordered.map((node, i) => node.id === original[i].id ? node : { ...node, position: original[i].position });
            if (!hasOverlap(placed)) return placed;
        }
        let index = 0;
        return placeRows(rows.map((row) => row.map(() => ordered[index++])), origin);
    }

    members.forEach((children, groupId) => {
        const group = updated.get(groupId)!;
        const arranged = arrange(children, { x: group.position.x + GROUP_WRAP_PADDING, y: group.position.y + GROUP_WRAP_TOP_PADDING }, true);
        arranged.forEach((node) => updated.set(node.id, node));
        // 已包住内容的分组直接平移，保留手动留白，避免小数坐标反复换算。
        const { left, top, right, bottom } = nodeBounds(arranged);
        if (left >= group.position.x && top >= group.position.y && right <= group.position.x + group.width && bottom <= group.position.y + group.height) return;
        const rect = getGroupWrapRect(arranged);
        updated.set(groupId, { ...group, position: { x: rect.x, y: rect.y }, width: rect.width, height: rect.height });
    });
    const bounds = nodeBounds([...blocks.values()].flat());
    let x = bounds.left;
    for (const block of blocks.values()) {
        if (!block.length) continue;
        const arranged = arrange(block, { x, y: bounds.top });
        x = nodeBounds(arranged).right + GAP;
        for (const node of arranged) {
            const previous = updated.get(node.id)!;
            const dx = node.position.x - previous.position.x;
            const dy = node.position.y - previous.position.y;
            updated.set(node.id, node);
            if (dx || dy) members.get(node.id)?.forEach((child) => {
                const current = updated.get(child.id)!;
                updated.set(child.id, { ...current, position: { x: current.position.x + dx, y: current.position.y + dy } });
            });
        }
    }
    return nodes.map((node) => updated.get(node.id)!);
}
