// Duplicate-name probe. Answers: when a second note with an existing name
// appears, what happens to existing [[Name]] links, and what does
// fileToLinktext return? Runs ONLY in the disposable vault.
(async () => {
  const EXPECTED_VAULT = "concordance-dupe-probe";
  const v = app.vault, mc = app.metadataCache, fm = app.fileManager;
  if (v.getName() !== EXPECTED_VAULT) {
    return `REFUSED: open vault is "${v.getName()}", not "${EXPECTED_VAULT}". Nothing done.`;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = [];
  const origFmt = v.getConfig("newLinkFormat");
  const origAuto = v.getConfig("alwaysUpdateLinks");

  const ensureFolder = async (p) => { if (!v.getAbstractFileByPath(p)) await v.createFolder(p); };
  const closeModals = () => {
    const texts = [];
    for (const el of document.querySelectorAll(".modal-container")) {
      texts.push(el.innerText.replace(/\s+/g, " ").trim().slice(0, 160));
      el.querySelector(".modal-close-button")?.click();
    }
    return texts;
  };

  const actions = {
    "create at vault root": async (n, k) => v.create(`${n}.md`, "dupe"),
    "create in other folder": async (n, k) => { await ensureFolder(`Y${k}`); return v.create(`Y${k}/${n}.md`, "dupe"); },
    "create (new-note path) at root": async (n, k) => fm.createNewMarkdownFile(v.getRoot(), n),
    "create (new-note path) in folder": async (n, k) => { await ensureFolder(`Y${k}`); return fm.createNewMarkdownFile(v.getAbstractFileByPath(`Y${k}`), n); },
    "rename into vault root": async (n, k) => { const f = await v.create(`Other${k}.md`, "dupe"); await fm.renameFile(f, `${n}.md`); },
    "rename in other folder": async (n, k) => { await ensureFolder(`Y${k}`); const f = await v.create(`Y${k}/Other${k}.md`, "dupe"); await fm.renameFile(f, `Y${k}/${n}.md`); },
    "move into other folder": async (n, k) => { await ensureFolder(`Z${k}`); await ensureFolder(`Y${k}`); const f = await v.create(`Z${k}/${n}.md`, "dupe"); await fm.renameFile(f, `Y${k}/${n}.md`); },
  };

  try {
    let k = 0;
    for (const fmt of ["shortest", "relative", "absolute"]) {
      for (const auto of [true, false]) {
        for (const [label, act] of Object.entries(actions)) {
          // Only the full action matrix under "shortest"; the other formats
          // get the two create cases, enough to see whether format matters.
          if (fmt !== "shortest" && !label.startsWith("create")) continue;
          k += 1;
          v.setConfig("newLinkFormat", fmt);
          v.setConfig("alwaysUpdateLinks", auto);
          const name = `Note${k}`;
          await ensureFolder(`X${k}`);
          const target = await v.create(`X${k}/${name}.md`, "# Heading\noriginal");
          await ensureFolder(`I${k}`);
          const indexPath = `I${k}/Index${k}.md`;
          const before = `- [[${name}]]\n- [[${name}|My alias]]\n- [[${name}#Heading]]`;
          await v.create(indexPath, before);
          await sleep(600);
          const linktextBefore = mc.fileToLinktext(target, indexPath, true);

          await act(name, k);
          await sleep(1500);
          const modals = closeModals();
          await sleep(300);

          const index = v.getAbstractFileByPath(indexPath);
          const after = await v.read(index);
          const resolves = mc.getFirstLinkpathDest(name, indexPath)?.path ?? "(unresolved)";
          const linktextAfter = mc.fileToLinktext(target, indexPath, true);

          out.push(`### ${k}. fmt=${fmt} alwaysUpdateLinks=${auto} | ${label}`);
          out.push(`  fileToLinktext(original): before=${JSON.stringify(linktextBefore)} after=${JSON.stringify(linktextAfter)}`);
          out.push(`  [[${name}]] from index now opens: ${resolves}  (original is X${k}/${name}.md)`);
          out.push(`  index rewritten: ${after !== before}${after !== before ? "\n    " + after.split("\n").join("\n    ") : ""}`);
          out.push(`  modal shown: ${modals.length ? modals.join(" || ") : "none"}`);
          out.push("");
        }
      }
    }
  } finally {
    v.setConfig("newLinkFormat", origFmt);
    v.setConfig("alwaysUpdateLinks", origAuto);
  }
  out.push(`(restored newLinkFormat=${v.getConfig("newLinkFormat")} alwaysUpdateLinks=${v.getConfig("alwaysUpdateLinks")})`);
  out.push(`Obsidian ${(await window.electron?.ipcRenderer?.invoke?.("version").catch(() => null)) ?? navigator.userAgent.match(/obsidian\/([\d.]+)/)?.[1] ?? "?"}`);
  return out.join("\n");
})()
