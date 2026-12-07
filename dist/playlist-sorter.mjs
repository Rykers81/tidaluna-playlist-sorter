// Playlist Sorter: a local TidaLuna plugin to reorder TIDAL playlists without drag and drop in TIDAL itself.
// Plain JavaScript, no build step: Luna's modules are taken from luna.core.modules, the way built plugins get them.

const PLUGIN_NAME = "@local/playlist-sorter";

const requireModule = (name) => {
	const mod = globalThis.luna?.core?.modules?.[name];
	if (mod === undefined) throw new Error(`Cannot find module ${name} in luna.core.modules`);
	// Same as built plugins: reload this plugin when the module's plugin reloads
	globalThis.luna.core.LunaPlugin.getByName(name)?.addDependant(globalThis.luna.core.LunaPlugin.getByName(PLUGIN_NAME));
	return mod;
};

const { Tracer } = requireModule("@luna/core");
const { redux, Playlist, TidalApi, ContextMenu, StyleTag } = requireModule("@luna/lib");

export const { trace } = Tracer("[PlaylistSorter]");
export const unloads = new Set();

// #region Styles
new StyleTag(
	"playlist-sorter",
	unloads,
	`
.pls-fab { position: fixed; right: 28px; bottom: 120px; z-index: 9000; padding: 10px 16px; border-radius: 999px; border: none;
	background: #1fd1c5; color: #000; font-weight: 600; font-size: 14px; cursor: pointer; box-shadow: 0 4px 14px rgba(0,0,0,.45); }
.pls-fab:hover { filter: brightness(1.1); }
.pls-backdrop { position: fixed; inset: 0; z-index: 10000; background: rgba(0,0,0,.6); display: flex; align-items: center; justify-content: center; }
.pls-modal { width: min(1200px, 94vw); height: 88vh; background: #18181b; color: #eee; border-radius: 12px; display: flex; flex-direction: column;
	box-shadow: 0 10px 40px rgba(0,0,0,.6); font-size: 13px; overflow: hidden; }
.pls-head { padding: 14px 18px 8px; display: flex; align-items: center; gap: 12px; }
.pls-head h2 { margin: 0; font-size: 18px; flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pls-bar { padding: 6px 18px; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; border-bottom: 1px solid #2c2c31; }
.pls-bar .pls-sep { width: 1px; height: 22px; background: #3a3a40; margin: 0 6px; }
.pls-modal button, .pls-modal select, .pls-modal input { background: #2a2a30; color: #eee; border: 1px solid #3a3a40; border-radius: 6px;
	padding: 5px 10px; font-size: 13px; font-family: inherit; }
.pls-modal button:hover:not(:disabled) { background: #36363d; cursor: pointer; }
.pls-modal button:disabled { opacity: .45; }
.pls-modal button.pls-primary { background: #1fd1c5; color: #000; border-color: #1fd1c5; font-weight: 600; }
.pls-modal input.pls-pos { width: 60px; text-align: right; }
.pls-modal input[type=search] { width: 200px; }
.pls-list { flex: 1; overflow-y: auto; user-select: none; }
.pls-row { display: grid; grid-template-columns: 56px minmax(0,3fr) minmax(0,2fr) minmax(0,2fr) 60px 96px; gap: 10px; padding: 5px 18px;
	border-bottom: 1px solid #222226; align-items: center; cursor: default; }
.pls-row > span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pls-row:hover { background: #222228; }
.pls-row.pls-sel { background: #1f4f4c; }
.pls-row.pls-moved .pls-idx { color: #1fd1c5; }
.pls-row.pls-drop-before { box-shadow: inset 0 2px 0 #1fd1c5; }
.pls-row.pls-drop-after { box-shadow: inset 0 -2px 0 #1fd1c5; }
.pls-colhead { font-weight: 600; color: #aaa; background: #1c1c20; position: sticky; top: 0; z-index: 1; cursor: default; }
.pls-colhead:hover { background: #1c1c20; }
.pls-idx { color: #888; text-align: right; font-variant-numeric: tabular-nums; }
.pls-dim { color: #9a9aa2; }
.pls-foot { padding: 10px 18px; display: flex; gap: 10px; align-items: center; border-top: 1px solid #2c2c31; }
.pls-foot .pls-status { flex: 1; color: #aaa; }
.pls-progress { height: 4px; background: #2a2a30; border-radius: 2px; overflow: hidden; width: 200px; display: none; }
.pls-progress > div { height: 100%; width: 0; background: #1fd1c5; transition: width .15s; }
.pls-help { color: #888; font-size: 12px; padding: 4px 18px 8px; }
`,
);
// #endregion

// #region TIDAL data
const itemType = (type) => (type === "video" ? "videos" : "tracks");

/** The playlist's entries in playlist order, always fresh from the server */
const fetchEntries = async (uuid) => {
	// A unique url gets the current order, the server caches this list for a while after changes
	const url = `https://desktop.tidal.com/v1/playlists/${uuid}/items?${TidalApi.queryArgs()}&limit=-1&_=${Date.now()}`;
	const res = await fetch(url, { headers: await TidalApi.getAuthHeaders() });
	if (!res.ok) throw new Error(`Loading the playlist failed: ${res.status} ${res.statusText}`);
	const body = await res.json();
	return body.items.map(({ item, type }) => {
		const artists = item.artists?.map((a) => a.name).join(", ") ?? item.artist?.name ?? "";
		return {
			itemId: item.itemUuid,
			id: String(item.id),
			type: itemType(type),
			title: item.version ? `${item.title} (${item.version})` : (item.title ?? ""),
			artist: artists,
			album: item.album?.title ?? "",
			duration: item.duration ?? 0,
			trackNumber: item.trackNumber ?? 0,
			volumeNumber: item.volumeNumber ?? 0,
			popularity: item.popularity ?? 0,
			dateAdded: item.dateAdded ?? "",
			releaseDate: item.album?.releaseDate ?? item.releaseDate ?? item.streamStartDate ?? "",
		};
	});
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Move the entries (already in the right order relative to each other) before `positionBefore`, or to the end */
const moveEntries = async (uuid, entries, positionBefore) => {
	const body = { data: entries.map(({ id, type, itemId }) => ({ id, type, meta: { itemId } })) };
	if (positionBefore !== undefined) body.meta = { mode: "INCREMENTAL", positionBefore };
	for (let attempt = 0; ; attempt++) {
		const { response } = await TidalApi.openApi.PATCH("/playlists/{id}/relationships/items", { params: { path: { id: uuid } }, body });
		if (response.ok) return;
		// Rate limited or server hiccup: back off and try again
		if ((response.status === 429 || response.status >= 500) && attempt < 6) {
			const retryAfter = Number(response.headers.get("retry-after"));
			await sleep(retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** attempt);
			continue;
		}
		throw new Error(`Moving tracks failed: ${response.status} ${response.statusText}`);
	}
};

// The same refresh TIDAL does after its own changes to a playlist
const refreshTidalViews = (uuid) => {
	redux.store.dispatch({ type: "etag/REMOVE_PLAYLIST_ETAG", payload: { playlistId: uuid } });
	redux.store.dispatch({ type: "content/INVALIDATE_TRACK_LIST", payload: { key: `playlists/${uuid}` } });
	redux.store.dispatch({ type: "tidalOpenPlatformApi/invalidateTags", payload: ["playlists"] });
};
// #endregion

// #region Planning the moves
/** Indexes into `seq` of a longest increasing subsequence */
const longestIncreasing = (seq) => {
	const tails = [];
	const prev = new Array(seq.length);
	for (let i = 0; i < seq.length; i++) {
		let lo = 0;
		let hi = tails.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (seq[tails[mid]] < seq[i]) lo = mid + 1;
			else hi = mid;
		}
		prev[i] = lo > 0 ? tails[lo - 1] : -1;
		tails[lo] = i;
	}
	const result = [];
	for (let i = tails.at(-1) ?? -1; i !== -1; i = prev[i]) result.push(i);
	return result.reverse();
};

const MAX_PER_REQUEST = 50;

/**
 * The moves that turn `current` into `target` (both arrays of itemIds, same members).
 * Entries on a longest common subsequence stay put; every other run of entries is moved in front of the next entry that stays.
 * A move takes entries that are in the right order relative to each other, so a run is split where it isn't.
 * @returns `{ items: itemId[], before?: itemId }[]`, to run in order
 */
const planMoves = (current, target) => {
	const targetIndex = new Map(target.map((id, i) => [id, i]));
	const currentIndex = new Map(current.map((id, i) => [id, i]));
	const staying = new Set(longestIncreasing(current.map((id) => targetIndex.get(id))).map((i) => current[i]));

	const moves = [];
	for (let i = 0; i < target.length; ) {
		if (staying.has(target[i])) {
			i++;
			continue;
		}
		let j = i;
		while (j < target.length && !staying.has(target[j])) j++;
		const run = target.slice(i, j);
		const anchor = target[j];
		// Split the run where the current order goes backwards, and at the per request limit
		const parts = [[run[0]]];
		for (let k = 1; k < run.length; k++) {
			const part = parts.at(-1);
			if (currentIndex.get(run[k]) > currentIndex.get(part.at(-1)) && part.length < MAX_PER_REQUEST) part.push(run[k]);
			else parts.push([run[k]]);
		}
		// Last part goes before the anchor, each earlier part before the part after it
		let before = anchor;
		for (let p = parts.length - 1; p >= 0; p--) {
			moves.push({ items: parts[p], before });
			before = parts[p][0];
		}
		i = j;
	}
	return moves;
};

/** Run `moves` on a copy of `order`, to check a plan */
const simulate = (order, moves) => {
	let list = order.slice();
	for (const { items, before } of moves) {
		const moving = new Set(items);
		const kept = list.filter((id) => !moving.has(id));
		// Moved entries keep their current order relative to each other
		const block = list.filter((id) => moving.has(id));
		const at = before === undefined ? kept.length : kept.indexOf(before);
		kept.splice(at, 0, ...block);
		list = kept;
	}
	return list;
};

const sameOrder = (a, b) => a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * Save `desired` (itemIds) as the playlist's order. Reads the server order first, so entries added or removed meanwhile are fine:
 * new ones stay at the end. Verifies afterwards and runs a second pass if the server ended up different.
 */
const saveOrder = async (uuid, desired, entriesById, onProgress) => {
	for (let pass = 1; pass <= 3; pass++) {
		const server = (await fetchEntries(uuid)).map((e) => e.itemId);
		const onServer = new Set(server);
		const wanted = new Set(desired);
		const target = [...desired.filter((id) => onServer.has(id)), ...server.filter((id) => !wanted.has(id))];
		if (sameOrder(server, target)) return { pass, done: true };

		const moves = planMoves(server, target);
		if (!sameOrder(simulate(server, moves), target)) throw new Error("Internal error: the planned moves don't give the wanted order");
		trace.log(`Pass ${pass}: ${moves.length} requests to reorder ${server.length} entries`);
		for (let m = 0; m < moves.length; m++) {
			onProgress(m, moves.length, pass);
			const { items, before } = moves[m];
			await moveEntries(
				uuid,
				items.map((id) => entriesById.get(id) ?? { itemId: id }),
				before,
			);
		}
		onProgress(moves.length, moves.length, pass);
		refreshTidalViews(uuid);
	}
	const final = (await fetchEntries(uuid)).map((e) => e.itemId);
	return { pass: 3, done: sameOrder(final, desired.filter((id) => final.includes(id))) };
};
// #endregion

// #region Sorting
const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
const byText = (key) => (a, b) => collator.compare(a[key], b[key]);
const byNumber = (key) => (a, b) => a[key] - b[key];
const byDate = (key) => (a, b) => (Date.parse(a[key]) || 0) - (Date.parse(b[key]) || 0);
const chain =
	(...cmps) =>
	(a, b) => {
		for (const cmp of cmps) {
			const r = cmp(a, b);
			if (r !== 0) return r;
		}
		return 0;
	};
const albumOrder = chain(byText("album"), byNumber("volumeNumber"), byNumber("trackNumber"), byText("title"));
const SORTS = {
	artist: { label: "Artist", cmp: chain(byText("artist"), albumOrder) },
	title: { label: "Title", cmp: chain(byText("title"), byText("artist")) },
	album: { label: "Album", cmp: chain(albumOrder, byText("artist")) },
	releaseDate: { label: "Release date", cmp: chain(byDate("releaseDate"), albumOrder) },
	dateAdded: { label: "Date added", cmp: byDate("dateAdded") },
	duration: { label: "Duration", cmp: byNumber("duration") },
	popularity: { label: "Popularity", cmp: byNumber("popularity") },
};

const formatDuration = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const formatDate = (d) => (d ? new Date(d).toLocaleDateString() : "");
// #endregion

// #region Editor
const el = (tag, props = {}, ...children) => {
	const node = Object.assign(document.createElement(tag), props);
	for (const child of children) node.append(child);
	return node;
};

let openEditor;

const openSorter = async (uuid) => {
	if (openEditor !== undefined) return;
	const playlist = await Playlist.fromId(uuid);
	if (playlist === undefined) return trace.msg.err("Couldn't load that playlist");
	if (!playlist.canEdit) return trace.msg.warn("You can only reorder playlists you created or collaborate on");

	const backdrop = el("div", { className: "pls-backdrop" });
	const modal = el("div", { className: "pls-modal" });
	backdrop.append(modal);
	document.body.append(backdrop);
	openEditor = backdrop;
	const status = el("span", { className: "pls-status", textContent: "Loading tracks…" });
	modal.append(el("div", { className: "pls-head" }, el("h2", { textContent: `Sort “${playlist.tidalPlaylist.title}”` })), status);

	let entries;
	try {
		entries = await fetchEntries(uuid);
	} catch (err) {
		trace.msg.err(err.message);
		close(true);
		return;
	}
	status.remove();

	const entriesById = new Map(entries.map((e) => [e.itemId, e]));
	let saved = entries.map((e) => e.itemId);
	let order = saved.slice();
	const selected = new Set();
	let anchor; // itemId for shift click ranges
	const undoStack = [];
	let busy = false;

	// #region Layout
	const head = modal.querySelector(".pls-head");
	const closeBtn = el("button", { textContent: "Close", onclick: () => close() });
	head.append(closeBtn);

	const sortSelect = el("select", {}, ...Object.entries(SORTS).map(([key, { label }]) => el("option", { value: key, textContent: label })));
	const dirSelect = el("select", {}, el("option", { value: "asc", textContent: "A→Z / old→new / short→long" }), el("option", { value: "desc", textContent: "Z→A / new→old / long→short" }));
	const sortBtn = el("button", { textContent: "Sort", title: "Sort the whole playlist (or only the selected tracks, if 2+ are selected)" });
	const shuffleBtn = el("button", { textContent: "Shuffle" });
	const reverseBtn = el("button", { textContent: "Reverse" });

	const topBtn = el("button", { textContent: "⤒ Top", title: "Alt+Home" });
	const upBtn = el("button", { textContent: "↑ Up", title: "Alt+↑" });
	const downBtn = el("button", { textContent: "↓ Down", title: "Alt+↓" });
	const bottomBtn = el("button", { textContent: "⤓ Bottom", title: "Alt+End" });
	// A plain text field (digits only): easier to type into than a number spinner
	const posInput = el("input", { type: "text", inputMode: "numeric", placeholder: "pos", className: "pls-pos" });
	posInput.addEventListener("input", () => (posInput.value = posInput.value.replace(/\D/g, "")));
	const posBtn = el("button", { textContent: "Move to #" });
	const search = el("input", { type: "search", placeholder: "Find & select (Enter)…" });

	modal.append(
		el(
			"div",
			{ className: "pls-bar" },
			sortSelect,
			dirSelect,
			sortBtn,
			shuffleBtn,
			reverseBtn,
			el("span", { className: "pls-sep" }),
			topBtn,
			upBtn,
			downBtn,
			bottomBtn,
			posInput,
			posBtn,
			el("span", { className: "pls-sep" }),
			search,
		),
		el("div", {
			className: "pls-help",
			textContent:
				"Click to select, Shift+click for a range, Ctrl+click to add. Drag selected rows to move them. Ctrl+A select all, Ctrl+Z undo. Nothing changes in TIDAL until you press Save.",
		}),
	);

	const list = el("div", { className: "pls-list" });
	const colHead = el(
		"div",
		{ className: "pls-row pls-colhead" },
		el("span", { className: "pls-idx", textContent: "#" }),
		el("span", { textContent: "Title" }),
		el("span", { textContent: "Artist" }),
		el("span", { textContent: "Album" }),
		el("span", { textContent: "Time" }),
		el("span", { textContent: "Added" }),
	);
	list.append(colHead);
	modal.append(list);

	const undoBtn = el("button", { textContent: "Undo" });
	const resetBtn = el("button", { textContent: "Reset" });
	const saveBtn = el("button", { className: "pls-primary", textContent: "Save to TIDAL" });
	const footStatus = el("span", { className: "pls-status" });
	const progress = el("div", { className: "pls-progress" }, el("div"));
	modal.append(el("div", { className: "pls-foot" }, footStatus, progress, undoBtn, resetBtn, saveBtn));
	// #endregion

	// #region Rows
	const savedIndex = () => new Map(saved.map((id, i) => [id, i]));
	let savedIdx = savedIndex();
	const rows = new Map();
	for (const e of entries) {
		const idx = el("span", { className: "pls-idx" });
		const row = el(
			"div",
			{ className: "pls-row", draggable: true },
			idx,
			el("span", { textContent: e.title, title: e.title }),
			el("span", { className: "pls-dim", textContent: e.artist, title: e.artist }),
			el("span", { className: "pls-dim", textContent: e.album, title: e.album }),
			el("span", { className: "pls-dim", textContent: formatDuration(e.duration) }),
			el("span", { className: "pls-dim", textContent: formatDate(e.dateAdded) }),
		);
		row.dataset.id = e.itemId;
		row._idx = idx;
		rows.set(e.itemId, row);
	}

	const render = () => {
		const frag = document.createDocumentFragment();
		let moved = 0;
		order.forEach((id, i) => {
			const row = rows.get(id);
			row._idx.textContent = String(i + 1);
			row.classList.toggle("pls-sel", selected.has(id));
			const isMoved = savedIdx.get(id) !== i;
			if (isMoved) moved++;
			row.classList.toggle("pls-moved", isMoved);
			frag.append(row);
		});
		list.append(frag);
		const dirty = !sameOrder(order, saved);
		footStatus.textContent = `${order.length} tracks · ${selected.size} selected${dirty ? ` · ${moved} at a new position (unsaved)` : ""}`;
		const noSel = selected.size === 0 || busy;
		for (const b of [topBtn, upBtn, downBtn, bottomBtn, posBtn]) b.disabled = noSel;
		undoBtn.disabled = undoStack.length === 0 || busy;
		resetBtn.disabled = !dirty || busy;
		saveBtn.disabled = !dirty || busy;
		for (const b of [sortBtn, shuffleBtn, reverseBtn]) b.disabled = busy;
	};

	const change = (next) => {
		if (sameOrder(next, order)) return;
		undoStack.push(order);
		if (undoStack.length > 200) undoStack.shift();
		order = next;
		render();
	};

	const selectedInOrder = () => order.filter((id) => selected.has(id));
	/** Put the selection, in its current order, so its first track is at `k` among the unselected ones */
	const moveSelectionTo = (k) => {
		const sel = selectedInOrder();
		const rest = order.filter((id) => !selected.has(id));
		k = Math.max(0, Math.min(k, rest.length));
		change([...rest.slice(0, k), ...sel, ...rest.slice(k)]);
		scrollToId(sel[0]);
	};
	const moveStep = (dir) => {
		const next = order.slice();
		const indexes = next.map((id, i) => (selected.has(id) ? i : -1)).filter((i) => i !== -1);
		if (dir > 0) indexes.reverse();
		for (const i of indexes) {
			const j = i + dir;
			if (j < 0 || j >= next.length || selected.has(next[j])) continue;
			[next[i], next[j]] = [next[j], next[i]];
		}
		change(next);
		scrollToId(dir < 0 ? selectedInOrder()[0] : selectedInOrder().at(-1));
	};
	const scrollToId = (id) => rows.get(id)?.scrollIntoView({ block: "nearest" });

	const applySort = (cmp) => {
		const sel = selected.size >= 2 ? selectedInOrder() : undefined;
		if (sel === undefined) return change(order.map((id) => entriesById.get(id)).sort(cmp).map((e) => e.itemId));
		// Sort only the selected tracks, within the positions they take
		const sorted = sel.map((id) => entriesById.get(id)).sort(cmp).map((e) => e.itemId);
		let k = 0;
		change(order.map((id) => (selected.has(id) ? sorted[k++] : id)));
	};
	// #endregion

	// #region Events
	sortBtn.onclick = () => {
		const { cmp } = SORTS[sortSelect.value];
		applySort(dirSelect.value === "desc" ? (a, b) => cmp(b, a) : cmp);
	};
	shuffleBtn.onclick = () => {
		const ids = selected.size >= 2 ? selectedInOrder() : order.slice();
		for (let i = ids.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[ids[i], ids[j]] = [ids[j], ids[i]];
		}
		const rank = new Map(ids.map((id, i) => [id, i]));
		applySort((a, b) => rank.get(a.itemId) - rank.get(b.itemId));
	};
	reverseBtn.onclick = () => {
		const ids = selected.size >= 2 ? selectedInOrder() : order;
		const rank = new Map(ids.map((id, i) => [id, -i]));
		applySort((a, b) => rank.get(a.itemId) - rank.get(b.itemId));
	};
	topBtn.onclick = () => moveSelectionTo(0);
	bottomBtn.onclick = () => moveSelectionTo(Infinity);
	upBtn.onclick = () => moveStep(-1);
	downBtn.onclick = () => moveStep(1);
	const moveToPos = () => {
		const p = parseInt(posInput.value, 10);
		if (Number.isFinite(p)) moveSelectionTo(p - 1);
	};
	posBtn.onclick = moveToPos;
	posInput.onkeydown = (e) => e.key === "Enter" && moveToPos();
	search.onkeydown = (e) => {
		if (e.key !== "Enter") return;
		const q = search.value.trim().toLowerCase();
		selected.clear();
		if (q) for (const id of order) {
			const t = entriesById.get(id);
			if (`${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(q)) selected.add(id);
		}
		render();
		const first = selectedInOrder()[0];
		if (first) scrollToId(first);
	};
	undoBtn.onclick = () => {
		if (undoStack.length === 0) return;
		order = undoStack.pop();
		render();
	};
	resetBtn.onclick = () => change(saved.slice());

	list.addEventListener("click", (e) => {
		const row = e.target.closest(".pls-row:not(.pls-colhead)");
		if (!row) return;
		const id = row.dataset.id;
		if (e.shiftKey && anchor !== undefined) {
			const a = order.indexOf(anchor);
			const b = order.indexOf(id);
			if (!e.ctrlKey) selected.clear();
			for (let i = Math.min(a, b); i <= Math.max(a, b); i++) selected.add(order[i]);
		} else if (e.ctrlKey || e.metaKey) {
			selected.has(id) ? selected.delete(id) : selected.add(id);
			anchor = id;
		} else {
			selected.clear();
			selected.add(id);
			anchor = id;
		}
		render();
	});

	// Drag and drop inside the editor
	let dropTarget;
	const clearDrop = () => {
		dropTarget?.row.classList.remove("pls-drop-before", "pls-drop-after");
		dropTarget = undefined;
	};
	list.addEventListener("dragstart", (e) => {
		const row = e.target.closest(".pls-row:not(.pls-colhead)");
		if (!row || busy) return e.preventDefault();
		if (!selected.has(row.dataset.id)) {
			selected.clear();
			selected.add(row.dataset.id);
			anchor = row.dataset.id;
			render();
		}
		e.dataTransfer.effectAllowed = "move";
		e.dataTransfer.setData("text/plain", `${selected.size} tracks`);
	});
	list.addEventListener("dragover", (e) => {
		const row = e.target.closest(".pls-row:not(.pls-colhead)");
		if (!row) return;
		e.preventDefault();
		const rect = row.getBoundingClientRect();
		const after = e.clientY > rect.top + rect.height / 2;
		if (dropTarget?.row !== row || dropTarget.after !== after) {
			clearDrop();
			dropTarget = { row, after };
			row.classList.add(after ? "pls-drop-after" : "pls-drop-before");
		}
		// Scroll when dragging near the top or bottom edge
		const lr = list.getBoundingClientRect();
		if (e.clientY < lr.top + 50) list.scrollTop -= 14;
		else if (e.clientY > lr.bottom - 50) list.scrollTop += 14;
	});
	list.addEventListener("dragleave", (e) => {
		if (!list.contains(e.relatedTarget)) clearDrop();
	});
	list.addEventListener("drop", (e) => {
		e.preventDefault();
		if (!dropTarget) return;
		const { row, after } = dropTarget;
		clearDrop();
		// Where the drop is, counted among the tracks that aren't moving
		const at = order.indexOf(row.dataset.id) + (after ? 1 : 0);
		const k = order.slice(0, at).filter((id) => !selected.has(id)).length;
		moveSelectionTo(k);
	});
	list.addEventListener("dragend", clearDrop);

	// Keep keys inside the editor so TIDAL's shortcuts (space = play etc) don't fire
	const onKey = (e) => {
		e.stopPropagation();
		const typing = e.target instanceof HTMLInputElement;
		if (e.key === "Escape") return close();
		if (typing) return;
		if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
			e.preventDefault();
			order.forEach((id) => selected.add(id));
			render();
		} else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
			e.preventDefault();
			undoBtn.onclick();
		} else if (e.altKey && e.key === "ArrowUp") {
			e.preventDefault();
			if (selected.size) moveStep(-1);
		} else if (e.altKey && e.key === "ArrowDown") {
			e.preventDefault();
			if (selected.size) moveStep(1);
		} else if (e.altKey && e.key === "Home") {
			e.preventDefault();
			if (selected.size) moveSelectionTo(0);
		} else if (e.altKey && e.key === "End") {
			e.preventDefault();
			if (selected.size) moveSelectionTo(Infinity);
		}
	};
	// Catch keys on window in the capture phase, before TIDAL's own key handlers can see (and swallow) them,
	// otherwise typing digits into the fields doesn't work
	const isOurs = (e) => e.target instanceof Node && backdrop.contains(e.target);
	const captureKeyDown = (e) => {
		if (!isOurs(e)) return;
		e.stopImmediatePropagation();
		onKey(e);
	};
	const captureOther = (e) => isOurs(e) && e.stopImmediatePropagation();
	window.addEventListener("keydown", captureKeyDown, true);
	window.addEventListener("keyup", captureOther, true);
	window.addEventListener("keypress", captureOther, true);
	window.addEventListener("beforeinput", captureOther, true);
	removeKeyListeners = () => {
		window.removeEventListener("keydown", captureKeyDown, true);
		window.removeEventListener("keyup", captureOther, true);
		window.removeEventListener("keypress", captureOther, true);
		window.removeEventListener("beforeinput", captureOther, true);
	};
	backdrop.addEventListener("mousedown", (e) => e.target === backdrop && close());
	backdrop.tabIndex = -1;
	backdrop.focus();

	saveBtn.onclick = async () => {
		busy = true;
		render();
		progress.style.display = "block";
		const bar = progress.firstChild;
		try {
			const result = await saveOrder(uuid, order, entriesById, (done, total, pass) => {
				bar.style.width = `${total ? (done / total) * 100 : 100}%`;
				footStatus.textContent = `Saving${pass > 1 ? ` (pass ${pass})` : ""}… ${done}/${total} moves`;
			});
			if (!result.done) throw new Error("TIDAL didn't end up in the wanted order, try Save again");
			saved = order.slice();
			savedIdx = savedIndex();
			undoStack.length = 0;
			trace.msg.log(`Saved the new order of “${playlist.tidalPlaylist.title}”`);
		} catch (err) {
			trace.msg.err(err.message ?? String(err));
		} finally {
			refreshTidalViews(uuid);
			busy = false;
			progress.style.display = "none";
			render();
		}
	};
	// #endregion

	function close(force) {
		if (!force && busy) return;
		if (!force && order !== undefined && saved !== undefined && !sameOrder(order, saved) && !confirm("Discard the unsaved order?")) return;
		backdrop.remove();
		removeKeyListeners();
		openEditor = undefined;
	}

	render();
};
let removeKeyListeners = () => {};
unloads.add(() => {
	removeKeyListeners();
	openEditor?.remove();
	openEditor = undefined;
});
// #endregion

// #region Entry points
// Right click a playlist (sidebar, grid, playlist page) > "Sort playlist…"
const menuButton = ContextMenu.addButton(unloads);
menuButton.text = "Sort playlist…";
ContextMenu.onMediaItem(unloads, async ({ mediaCollection, contextMenu }) => {
	if (!(mediaCollection instanceof Playlist) || !mediaCollection.canEdit) return;
	menuButton.onClick(() => {
		redux.actions["contextMenu/CLOSE"]();
		openSorter(mediaCollection.uuid).catch((err) => trace.msg.err(err.message ?? String(err)));
	});
	await menuButton.show(contextMenu);
});

// A floating "Sort" button while an editable playlist's page is open
const fab = el("button", { className: "pls-fab", textContent: "⇅ Sort playlist", title: "Playlist Sorter" });
fab.style.display = "none";
document.body.append(fab);
unloads.add(() => fab.remove());
const editable = new Map();
let fabUUID;
const updateFab = async () => {
	const uuid = Playlist.currentUUID;
	fabUUID = uuid;
	if (uuid === undefined) return (fab.style.display = "none");
	if (!editable.has(uuid)) {
		editable.set(uuid, false);
		const playlist = await Playlist.fromId(uuid).catch(() => undefined);
		editable.set(uuid, playlist?.canEdit ?? false);
	}
	fab.style.display = fabUUID === uuid && editable.get(uuid) && openEditor === undefined ? "block" : "none";
};
fab.onclick = () => fabUUID && openSorter(fabUUID).catch((err) => trace.msg.err(err.message ?? String(err)));
const fabTimer = setInterval(() => updateFab().catch(() => {}), 800);
unloads.add(() => clearInterval(fabTimer));
// #endregion
