# How Obsidian actually resolves wikilinks

The decision these measurements fed into: [`decisions/issue-17-link-style.md`](decisions/issue-17-link-style.md).

Measured against Obsidian 1.13.7 using the `test-vault/` fixture and
`test-vault/probe.js`, run through `obsidian eval`. Obsidian does not document
its resolution algorithm, so everything below is observed behavior rather than
a documented contract. Re-run the probe before relying on it after an upgrade.

The only officially documented part is the "New link format" setting itself:
https://obsidian.md/help/settings

## Resolution

`getFirstLinkpathDest(link, source)` observed results:

| Link                      | Source               | Resolves to                         |
| ------------------------- | -------------------- | ----------------------------------- |
| `afolder/amarkdowndoc`    | `A/mytheme/index.md` | `A/mytheme/afolder/amarkdowndoc.md` |
| `./afolder/amarkdowndoc`  | `A/mytheme/index.md` | `A/mytheme/afolder/amarkdowndoc.md` |
| `afolder/bdoc`            | `B/mytheme/index.md` | `afolder/bdoc.md` (vault root wins) |
| `./afolder/bdoc`          | `B/mytheme/index.md` | `B/mytheme/afolder/bdoc.md`         |
| `afolder/cdoc`            | `C/index.md`         | `C/myafolder/cdoc.md` (!)           |
| `./afolder/cdoc`          | `C/index.md`         | unresolved                          |
| `../mytheme/afolder/ddoc` | `D/inbox/index.md`   | `D/mytheme/afolder/ddoc.md`         |

Three things follow, and they matter for any generated link text:

1. A bare path is **not** resolved relative to the source note. It is matched
   against the end of every path in the vault, with source-folder candidates
   only sorted first. A link with no relationship to the source still resolves.
2. An exact vault-root path takes priority over any suffix match, so a
   root-level twin silently steals the link.
3. Suffix matching is **not folder-segment aware**. A link to `afolder/cdoc`
   resolves into a folder named `myafolder`.

A leading `./` avoids all three. It is matched exactly against the source
folder, beats a root-level twin, and fails loudly (unresolved) rather than
silently landing on the wrong file.

## Generation

What Obsidian writes, per "New link format", for a note in a subfolder of the
source note's folder:

| Setting                     | Generated                            |
| --------------------------- | ------------------------------------ |
| Shortest path when possible | `[[amarkdowndoc]]`                   |
| Relative path to file       | `[[afolder/amarkdowndoc]]`           |
| Absolute path in vault      | `[[A/mytheme/afolder/amarkdowndoc]]` |

When the source note sits outside the folder being linked into, relative mode
emits `[[../mytheme/afolder/ddoc]]`.

Note that relative mode never emits a leading `./` for a descendant path, so
Obsidian's own relative links are subject to points 1 through 3 above.

`fileToLinktext` reads `newLinkFormat` but not `useMarkdownLinks`, so it yields
the path shape while leaving link syntax to the caller.
`generateMarkdownLink` reads both.

## What renames do to a generated block

Tested by putting three link styles inside a real `%% concordance:start %%`
block, enabling "Automatically update internal links", and renaming through
`fileManager.renameFile`.

Starting block, and what one rename produced with the vault set to "shortest":

    - [[afolder/edoc1]]                  ->  - [[edoc1-renamed]]
    - [[E/mytheme/afolder/edoc2]]        ->  - [[edoc2-renamed]]
    - [[edoc3]]                          ->  - [[edoc3-renamed]]

Four things to know:

1. **The markers protect nothing.** Links between `concordance:start` and
   `concordance:end` are ordinary links and Obsidian rewrites them in place.
2. **The rewrite does not preserve the existing style.** It writes whatever the
   vault's "New link format" says at the moment of the rename. An absolute link
   becomes a shortest-path link if that is how the vault is configured.
3. **Only the renamed target's line is touched**, so a block gradually
   accumulates a mix of styles rather than converting all at once.
4. **Moving the index note does not break a bare relative link**, because such a
   link was never resolved relative to the source. A genuinely relative
   `./afolder/edoc1` link _does_ break, resolving to nothing.

The practical consequence is that any link style the plugin picks independently
of the vault setting will be fought by Obsidian on every rename, producing
diff churn with no change in meaning. Emitting what the vault setting would
emit makes the rewrite a no-op.

Note that "Automatically update internal links" was `false` in this freshly
created vault, so this only affects users who have turned it on.

## Duplicate note names

Measured against Obsidian 1.16.2 on 2026-12-29 with `test-vault/dupe-probe.js`
in a disposable vault. Each case started from a note `X/NoteN.md` and an index
`I/IndexN.md` holding `[[NoteN]]`, `[[NoteN|My alias]]` and `[[NoteN#Heading]]`,
then made a second note with the same name. The probe covered every
"New link format" with "Automatically update internal links" on and off, and
reached the files through the API (`vault.create`, `fileManager.createNewMarkdownFile`,
`fileManager.renameFile`), not through the UI.

### Creating a duplicate rewrites nothing

Creating a same-named note never changed an existing link and never showed a
prompt, under any setting. Existing bare links then open whichever note
Obsidian ranks first:

| Duplicate created              | Bare `[[Name]]` from the index opens |
| ------------------------------ | ------------------------------------ |
| `Name.md` at the vault root    | the new root note (always)           |
| `Aaa/Alpha.md`, original `Zorig/Alpha.md` | the new note           |
| `Y/Note.md`, original `X/Note.md` | the original                      |
| either, link from the duplicate's own folder | the same-folder note  |

The ranking is neither creation order nor plain alphabetical order (a
case-only pair, `Ccase/beta` then `Bcase/Beta`, kept the older note). A bare
link that opens the right note today can switch later because of a note
created anywhere in the vault. Forum reports of a prompt on note creation
could not be reproduced through the API; they may come from UI-only paths.

### Renaming or moving into a clash rewrites links to the full path

When a rename or move produced the duplicate, Obsidian rewrote every existing
link to the original note to its full vault path, keeping aliases and
subpaths:

    - [[Note5]]              ->  - [[X5/Note5]]
    - [[Note5|My alias]]     ->  - [[X5/Note5|My alias]]
    - [[Note5#Heading]]      ->  - [[X5/Note5#Heading]]

This happened with "Automatically update internal links" off as well, which
may be because the API call skips the UI prompt.

### What `fileToLinktext` returns

| New link format | Unique name | After a duplicate appears |
| --------------- | ----------- | ------------------------- |
| shortest        | `Note1`     | `X1/Note1` (full vault path, not the shortest suffix) |
| relative        | `../X15/Note15` | unchanged             |
| absolute        | `X23/Note23` | unchanged                |

Names that differ only in case count as duplicates.

### What Concordance does with this

`linkStyle="auto"` follows the "shortest" behavior: the bare name while it is
unique in the vault (compared without regard to case), the full vault path once
it is not. It does not call `fileToLinktext`, because in a vault set to
relative or absolute paths that would rewrite every generated link.

Because the link text for a note can change when an unrelated note is created
or deleted, each existing link is resolved with `getFirstLinkpathDest` before
the new block is written. An old link that opens a note still in the index is
reported as relinked ("Notes → X/Notes") instead of removed and added, and its
alias and subpath move to the new link text, as Obsidian does on rename. An old
link that now opens a different note, such as a new root-level twin, is
reported as removed.
