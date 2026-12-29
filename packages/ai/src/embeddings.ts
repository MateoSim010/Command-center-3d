/**
 * Meaning-based search (embeddings), computed only by a local model. Several embedding models
 * are trained with a short instruction in front of the text; using it improves matching.
 */

/** At most this many characters of a section are embedded (models cut longer text anyway). */
export const EMBED_MAX_CHARS = 2000;

const base = (model: string) => model.replace(/:latest$/, '').split(':')[0] ?? model;

/** Text to embed for a note section: title and heading give the section its context. */
export function documentText(
  model: string,
  section: { title: string; heading: string | null; content: string },
): string {
  const title = section.heading ? `${section.title} › ${section.heading}` : section.title;
  const text = section.content.slice(0, EMBED_MAX_CHARS);
  switch (base(model)) {
    case 'embeddinggemma':
      return `title: ${title} | text: ${text}`;
    case 'nomic-embed-text':
      return `search_document: ${title}\n\n${text}`;
    default:
      return `${title}\n\n${text}`;
  }
}

/** Text to embed for a question. */
export function queryText(model: string, question: string): string {
  const q = question.slice(0, EMBED_MAX_CHARS);
  switch (base(model)) {
    case 'embeddinggemma':
      return `task: search result | query: ${q}`;
    case 'nomic-embed-text':
      return `search_query: ${q}`;
    default:
      return q;
  }
}

/** Whether an installed model name ("bge-m3:latest") is the configured one ("bge-m3"). */
export function sameModel(installed: string, configured: string): boolean {
  const norm = (n: string) => (n.includes(':') ? n : `${n}:latest`);
  return norm(installed) === norm(configured);
}
