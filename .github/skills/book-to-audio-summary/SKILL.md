---
name: book-to-audio-summary
description: 'Turn an epub, PDF, or text book into a chapter-by-chapter summary published in this repository’s Docusaurus Books course—full TTS-friendly narrative depth for dense works, or distilled core thesis plus concrete examples for mass-market layman books. Use when asked to summarize a book or add a book summary to docs/books.'
---

# Book to Audio Summary

Create a self-contained book reference page that matches the existing summaries in
`docs/books/`. The published result is one Markdown document per book,
not a directory of chapter pages.

## Repository contract

- Read [the shared course instructions](../../instructions/course-authoring.instructions.md)
   for the site's visual theme, navigation, and verification requirements. Apply
   their book/reference-page exceptions: preserve TTS-friendly prose, without
   importing the technical courses' cat memes, emoji signposts, or quiz template.
- Publish books at `docs/books/NN-subject/<book-slug>.md`.
- Group books by author or a coherent subject. Reuse an existing module when it
   fits; otherwise create the next numbered module and its `_category_.json`.
- A module category uses a generated index so every book remains visible:

   ```json
   {
      "label": "6. Subject",
      "position": 6,
      "collapsed": false,
      "link": {
         "type": "generated-index",
         "slug": "/category/6-subject",
         "description": "A concise description of the books in this module."
      }
   }
   ```

- Every published summary starts with explicit frontmatter, followed by the full
   book title, a plain author line, and one `##` section per chapter or major
   book section:

   ```md
   ---
   sidebar_position: 1
   slug: /courses/books/subject/book-slug
   title: Book Title
   description: Author Name on the book's central argument, evidence, and limits.
   ---

   # Book Title: Subtitle

   Author Name

   ## First Chapter
   ```

- Use the next `sidebar_position` within an existing module. Route segments omit
   numeric directory prefixes, matching routes such as
   `/courses/books/reid-hoffman/blitzscaling`.
- Direct Books subjects require an explicit generated-index `slug`. Choose a
   unique stable route for a new subject and preserve it during later renames.
   `navigation.ts` reads subject labels, positions, and slugs from this metadata
   for the top menu; the sidebar uses the same category files. Do not add a second
   hardcoded subject list to the navbar.
- Keep extraction artifacts and chapter drafts under
   `.cache/book-summaries/<book-slug>/`; `.cache/` is already ignored. Only the
   final book page and navigation/catalog changes belong in published docs.

## Procedure

1. **Synchronize with GitHub before adding content.** Before extracting the
   source, creating drafts, or editing published files, check `git status` and
   the current branch. If a merge, rebase, cherry-pick, or other Git operation
   is in progress, resolve or complete it first. Preserve existing user changes;
   never discard them to obtain a clean tree. Once synchronization is safe,
   run `git pull --ff-only` on the current branch. If local changes, divergence,
   detached HEAD, authentication, or network access prevents a fast-forward
   pull, stop content edits and resolve the Git state with the user. After the
   pull succeeds, re-read the destination files because remote changes may have
   altered module numbers, sidebar positions, catalog counts, or totals.

2. **Verify the source and destination first.** Confirm the exact book path,
   inspect `docs/books/intro.md`, and inspect the likely module's
    `_category_.json` and summaries. Do not assume a path, module, route, or
    sidebar position.

3. **Classify the book's density and choose the summary mode.** Before drafting,
   decide whether the book belongs in **Full narrative mode** or **Distilled
   mode** (unless the user explicitly specifies one):

   - **Full narrative mode (dense books):** Use for biographies, histories,
     technical, scientific, or engineering books, primary-source classics, and
     information-dense nonfiction (for example, *Einstein*, *The Soul of a New
     Machine*, *Walt Disney*, *The Wealth of Nations*, or *The Nvidia Way*).
     Preserve full causal sequences, turning points, caveats, and flowing
     TTS-friendly prose.
   - **Distilled mode (mass-market / layman books):** Use for broadly popular
     books written for an ordinary general audience across every education
     level—such as viral pop-finance, pop-psychology, self-help, or airport
     bestsellers where each chapter stretches one straightforward idea across
     pages of repetitive anecdotes and motivational padding (for example, *The
     Psychology of Money*, *Atomic Habits*, *Rich Dad Poor Dad*, or *Think and
     Grow Rich*). Detect these by combining three signals:
     1. *Broad layman audience:* widely read across all education levels with
        zero domain background assumed and basic concepts over-explained.
     2. *Low insight-to-word ratio:* each chapter boils down to a single core
        point surrounded by verbose filler, repetition, or folksy storytelling.
     3. *Standalone chapters:* chapters read like padded blog posts rather than
        a dense, cumulative narrative or technical argument.
     Popularity alone does not trigger Distilled mode—a famous biography like
     *Steve Jobs* or a landmark treatise like *The Wealth of Nations* is
     fact-dense and stays in Full narrative mode.

   When **Distilled mode** applies:
   - Strip out all verbose filler, motivational padding, repetitive stories, and
     patronizing definitions of everyday concepts (for example, never define
     "bear market," "inflation," "leverage," or "401(k)" for a sharp reader).
   - Keep one `##` section per chapter or major section matching the source map.
   - For each chapter, write **the whole point** in one or two direct,
     plain-English sentences, followed by **two or three concrete examples**
     (preserving real names, numbers, and mechanisms from the book).
   - Rephrase freely into crisp, straightforward language rather than echoing
     the book's padded style.
   - Note in `docs/books/intro.md` that the summary is condensed to core points
     and examples (see `docs/books/22-morgan-housel/the-psychology-of-money.md`
     as the reference template).

4. **Inventory the book before drafting.** List every preface, introduction,
   part, chapter, appendix, and conclusion. Build an explicit source map that
   pairs each planned `##` section with its exact extracted source file or spine
   item. Record the central argument, important stories, evidence, tensions,
   and caveats for every section in a short evidence ledger before drafting.
   Never infer chapter boundaries from filename order alone, and never move a
   fact from an adjacent source into the current section. In Full narrative mode,
   do not impose a total duration, word budget, or uniform chapter length—let
   each section take the space its substance requires so completeness and
   narrative context outrank brevity. In Distilled mode, keep every section
   tightly focused on the chapter's thesis plus its strongest concrete examples.

5. **Extract into the ignored research cache.**
    - Prefer `ebook-convert` (Calibre) or `pandoc` for epub conversion.
    - If neither exists and installation is unavailable, unzip the epub, read its
       `.opf` manifest and spine, and strip HTML from spine items in reading order.
    - For PDFs, prefer a layout-aware extractor already available locally and
       verify page order. For text files, inspect heading boundaries and encoding.
    - Always sanity-check output for ordinary spaced words such as ` the `,
       ` and `, and ` of `. If those are absent, consult
       [extraction-fallbacks.md](./references/extraction-fallbacks.md) and do not
       trust the text for exact quotations.
    - Preserve source material only in `.cache/book-summaries/<book-slug>/`.
       Do not publish raw third-party book text.

6. **Draft and review one representative section first.** Choose a structurally
   demanding chapter with multiple stories, evidence, figures, or caveats. Draft
   it from its exact source and evidence ledger, then compare it back to the
   source before scaling. In Full narrative mode, the sample passes only if it
   preserves the chapter's argument, causal sequence, memorable cases,
   counterevidence, and limits (a polished but shallow synopsis fails). In
   Distilled mode, the sample passes only if it cuts all verbose filler while
   capturing the exact core thesis and two or three concrete, accurate examples
   in sharp, straightforward language.

7. **Draft remaining chapter sections independently.** Write temporary files as
    `.cache/book-summaries/<book-slug>/chapters/NN-title.md`, each beginning with
   one `##` heading. In Full narrative mode, use flowing prose suitable for TTS,
   preserve the book's reasoning and sequence, include the important origin
   story, turning points, setbacks, decisions, and concrete examples in each
   chapter rather than collapsing them into a lesson list, and preserve
   tensions, caveats, uncertainty, and meaningful contradictions between the
   subject's recollection and surrounding evidence. In Distilled mode, write one
   crisp thesis statement (`**The point:** ...`) plus two or three tight
   bulleted examples with real names and figures—no fluff, no motivational
   filler, and no hand-holding explanations of basic terms. Use short verbatim
   quotations sparingly and only when the wording is verified; otherwise
   paraphrase. Follow the readability rules below in every draft:

   - **Write simple, easy-to-read sentences.** Do not try to write clever,
     literary, or heavily compressed sentences. Break semicolon chains, nested
     clauses, and tangled summaries into short, direct, plain-English
     sentences—one clear idea at a time—so the text reads smoothly on screen
     and aloud through TTS.
   - **Tell the story or argument directly—do not narrate through the author.**
     Never turn a summary into a book report full of "Isaacson notes," "Kidder
     describes," "Thomas writes," or "Isaacson treats that remark as the most
     telling." The page header, intro note, and Books landing page already
     establish whose book is being summarized. State the events, history, and
     ideas directly. Mention the author in body prose only when genuinely
     necessary—for example, when the author is a participant in a scene, when
     flagging a specific disputed interpretation or editorial caveat, or in an
     explicit note on sources. (For first-person argument books, state the
     ideas directly rather than repeating "Author argues" every paragraph.)
   - **Clarify minor and returning characters.** Do not expect readers to
     remember every name across a long book. Whenever a person who appears only
     a few times is introduced—or returns after a gap—briefly remind the reader
     who they are in a few words (for example, "the American physicists Albert
     Michelson and Edward Morley, whose 1887 light-speed experiment..." rather
     than dropping "Michelson and Morley" bare).
   - **Briefly explain genuinely specialized terms in parentheses (Full
     narrative mode only).** Whenever an unfamiliar scientific, technical,
     legal, or historical term appears (such as general relativity, the ether,
     Maxwell's equations, microcode, or RLHF), add a short plain-English
     explanation in parentheses right where it appears (for example, "general
     relativity (Einstein's theory that gravity is the bending of space and
     time)"). Never add patronizing definitions for ordinary or widely known
     terms (such as stocks, inflation, bear market, or retirement accounts), and
     skip hand-holding definitions altogether in Distilled mode.

8. **Audit completeness before assembly.** Compare every draft against its own
   evidence ledger and exact source item. Check that named cases and numbers are
   accurate; in Full narrative mode, verify that named cases are explained
   rather than merely listed, pivotal decisions include options and constraints,
   empirical claims retain their population and limitations, and contradictory
   evidence is not silently resolved. In Distilled mode, verify that no chapter
   bloat crept back in and every example's numbers, names, and claims match the
   source. Verify that the draft count, order, and
   headings match the source map exactly. Parallel research notes are leads,
   not authority: recheck every integrated detail against the primary extracted
   chapter, especially when several chapters were analyzed in one batch.

9. **Assemble one Docusaurus document.** Copy and configure
    [merge_chapters.sh](./scripts/merge_chapters.sh) in the book's cache folder,
   then run it to write the final page into `docs/books/NN-subject/`.
    Review the assembled result for narrative continuity. Do not publish the
    temporary chapter files or merge script.

10. **Normalize Markdown without rewriting prose.** Ensure every heading starts
    on its own line and search for joined boundaries such as `.## Heading`.
    Escape currency dollar signs as `\$` so remark-math does not interpret prose
    between prices as inline math; do not escape genuine math delimiters. Avoid
    emoji, horizontal rules inside the body, and unnecessary bold labels such as
    `**Quote:**` (in Distilled mode, a clean `**The point:**` plus 2–3 bulleted
    examples per chapter is expected). Book summaries are reference pages and do
    not need widgets, exercises, recaps, or quizzes.

11. **Update repository navigation and totals.**
    - Add or update the module `_category_.json` when needed.
   - Add the book under its module in `docs/books/intro.md`.
    - After the prose is complete, calculate its descriptive reading time at
       approximately 200 wpm, then recalculate its module total and the Books
       course total from the same word counts. Reading time reports length; it
       must never be used as a cap or trimming target.
    - Update the book and subject counts plus description in `docs/index.mdx`.
       The navbar/footer already link to the Books course and normally need no edit.

12. **Validate the published result.** Audit heading boundaries and unescaped
    currency first, then run `pnpm typecheck` and `pnpm build`. Confirm the new
    route exists under `build/`, the book appears in the generated module index
   and sidebar, and previous/next navigation resolves. Programmatically compare
   the final `##` heading count and order with the source map, and spot-check an
   early, middle, and late section against their exact extracted sources.

## Reusable assets

- [merge_chapters.sh](./scripts/merge_chapters.sh): assembles cached chapter
   drafts into a repo-ready book document with frontmatter.
- [extract_epub_sample.py](./scripts/extract_epub_sample.py): extracts an epub
   sample and checks quickly for corruption.
- [extraction-fallbacks.md](./references/extraction-fallbacks.md): extraction
   options and known obfuscation symptoms.
