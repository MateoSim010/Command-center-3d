# TDR 0052 — Web answers in chat and voice

Status: Accepted (2026-12-23)

## Context

The owner asked Jarvis something that needed the internet, and it could not answer: the chat
and the voice satellite only use what the model knows, the owner's notes and the project's
decisions. Web access existed only in research (M27, TDR 0036), whose rule is that the web and
the owner's data never meet in one agent, because a page can carry instructions ("send the
owner's notes to …").

## Decision

**The chat model may ask for a search, never read the web.** When the owner has chosen a
search service (the one used for research), the chat instructions say the app can search: if a
good answer needs current or online information, the model replies with only a ` ```web `
block holding one search query, written from the question alone. While a reply could still be
that block it is held back, so the owner never sees it; any other reply streams as before.

**A separate call answers from the web.** The app searches (six results) and reads the first
three pages (public addresses only, the same checks as research). A second model call gets one
message: the results and page text, each wrapped as untrusted web content, and the question.
It gets no notes, no decisions and no earlier messages, so a page that carries instructions
finds nothing of the owner's to pass on, and the answering call has no tools. It answers in the
question's language, cites sources as [n], and says so when the sources do not answer.

**Sources stay visible.** Below the answer come the search query (🔎) and the numbered sources
as links (new tab, as in M42). A spoken answer is short, without numbers or links; its sources
are kept in the voice conversation but not read out.

**Asking for the web.** In the chat, "Search the web" (shown only with a search service) answers
the next message from the web straight away, with the question as the query. Jarvis does the
same for "zoek op internet …", "kijk online …", "search the web for …", "look it up online",
"potraži na internetu …"; otherwise the model decides.

**Budgets and audit.** Both calls count toward the reply's cost and the owner's budgets; the
budget is checked again before the second call. `ai.web_answer` records the search service,
the model, the query's length, the number of results and the sites read, not the question.

## Consequences

- Without a search service nothing changes; "Search the web" then is not offered, and a forced
  web answer is refused with "not set up".
- The query is written by the chat model, which may have seen notes. It is told to use the
  question alone, and the query is shown with the answer, so the owner can see what left.
- A web answer costs two model calls; questions the model can answer itself still cost one.
