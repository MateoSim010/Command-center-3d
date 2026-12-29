/**
 * Runs the mock Anthropic API as a standalone process for end-to-end tests:
 *   MOCK_ANTHROPIC_PORT=3199 MOCK_ANTHROPIC_KEYS=sk-ant-e2e tsx src/testing/serve.ts
 * Never used in production; it only answers keys it was told to accept.
 */
import { type MockTurn, startMockAnthropic } from './mock-anthropic.js';

const port = Number(process.env.MOCK_ANTHROPIC_PORT ?? 3199);
const validKeys = (process.env.MOCK_ANTHROPIC_KEYS ?? 'sk-ant-test-valid').split(',');
const mock = await startMockAnthropic({
  port,
  validKeys,
  chunkDelayMs: Number(process.env.MOCK_ANTHROPIC_CHUNK_DELAY_MS ?? 40),
  reply: (body) => {
    const content = body.messages.at(-1)?.content ?? '';
    const last = typeof content === 'string' ? content : JSON.stringify(content);
    // "long" asks for a slow reply (~20 s at the default delay) so tests can always stop it
    // midway, even on a slow machine. Stopping closes the stream early.
    if (/\blong\b/i.test(last)) return Array.from({ length: 500 }, (_, i) => `word${i} `);
    // Web answers (M46): the answering call cites the first source; "web reply" asks for a
    // search when the app offers one (in pieces, so holding the block back is tested).
    if (last.includes('<<<WEB CONTENT')) {
      return ['Most leading food crops ', 'depend on animal pollinators such as bees [1].'];
    }
    if (/\bweb reply\b/i.test(last) && JSON.stringify(body.system ?? '').includes('web block')) {
      return ['``', '`web\nbees food', ' crops\n``', '`'];
    }
    // "computer reply" opens an app and a website on the owner's computer (M51), in pieces.
    if (/\bcomputer reply\b/i.test(last)) {
      return [
        'Opening Spotify and the news.\n\n```computer\n[{"action":"open_app",',
        '"target":"Spotify"},{"action":"open_website","target":"nos.nl"}]\n```',
      ];
    }
    // "change reply" proposes a change to the Command Center itself (M53), in pieces.
    if (/\bchange reply\b/i.test(last)) {
      return [
        'I can change that.\n\n```change\n{"title":"Agent notes",',
        '"request":"Add a short notes file for the agents."}\n```',
      ];
    }
    // "screen reply" proposes a screen task (M52), in pieces.
    if (/\bscreen reply\b/i.test(last)) {
      return [
        'I can let a screen agent do that.\n\n```screen\n{"title":"Weekly report",',
        '"task":"Send the weekly report: open the mail app and press Send."}\n```',
      ];
    }
    // "spending space" and "explain space" take the owner into a space (M48), in pieces.
    if (/\bspending space\b/i.test(last)) {
      return [
        'Here is what you spent this month.\n\n```space\n{"kind":"analytics",',
        '"title":"Spending this month"}\n```',
      ];
    }
    if (/\bexplain space\b/i.test(last)) {
      return [
        '## You ask\nYou type or say a question.\n\n## The AI answers\nIt picks a model ',
        'within your budget.\n\n## You approve\nNothing goes out without you.\n\n',
        '```space\n{"kind":"explain","title":"How it works"}\n```',
      ];
    }
    // "how a car works": an explanation with a scene and choices, but no space block (TDR 0071).
    if (/\bhow a car works\b/i.test(last)) {
      return [
        'An engine turns fuel into movement.\n\n```scene\n{"title":"A car","objects":[',
        '{"shape":"box","at":[0,0.6,0],"size":[4,0.5,1.6],"color":"blue","opacity":0.4,"label":"Body"},',
        '{"shape":"box","at":[-1.4,0.7,0],"size":[0.8,0.6,0.8],"color":"orange","label":"Engine"},',
        '{"shape":"cylinder","at":[0.2,0.4,0],"radius":0.07,"height":2.6,"rotate":[0,0,90],"color":"gray","label":"Drive shaft"},',
        '{"shape":"box","at":[1.6,0.7,0],"size":[0.6,0.4,1],"color":"green","label":"Tank"}]}\n```\n\n',
        '## From fuel to movement\n1. **Tank**: a pump sends fuel to the engine.\n2. **Engine**: it burns the fuel.\n\n',
        '## What the rest does\n- **Cooling**: takes heat away.\n- **Brakes**: turn speed into heat.\n\n',
        '```choices\nWhat next?\n- Tell me about spending space\n- The brakes\n```',
      ];
    }
    // "3d reply" answers with a scene (M44).
    if (/\b3d reply\b/i.test(last)) {
      return [
        'A table with a lamp:\n\n```scene\n{"title":"Table and lamp","objects":[',
        '{"shape":"box","at":[0,0.75,0],"size":[2,0.1,1],"color":"orange","label":"Table top"},',
        '{"shape":"cylinder","at":[0.6,1.05,0],"radius":0.1,"height":0.5,"color":"gray"},',
        '{"shape":"sphere","at":[0.6,1.4,0],"radius":0.2,"color":"yellow","label":"Lamp"}],',
        '"arrows":[{"from":[0.6,1.4,0],"to":[0.6,0.85,0.4],"label":"Light"}]}\n```',
      ];
    }
    // "picture reply" answers with a diagram and two charts (M43), in pieces.
    if (/\bpicture reply\b/i.test(last)) {
      return [
        'How a sign-up flows:\n\n```diagram\nVisitor fills in the form -> Check the email\n',
        'Check the email -> Create the account: valid\nCheck the email -> Show an error: invalid\n',
        'Show an error -> Visitor fills in the form: try again\n```\n\n',
        '```chart\n{"type":"bar","title":"Sign-ups per channel","x":["Website","Friends","Newsletter"],',
        '"series":[{"name":"Sign-ups","values":[42,17,9]}]}\n```\n\n',
        '```chart\n{"type":"line","title":"Visits per month","x":["Jan","Feb","Mar","Apr"],',
        '"series":[{"name":"2025","values":[120,135,150,160]},{"name":"2026","values":[140,160,null,210]}]}\n```',
      ];
    }
    // "rich reply" answers with Markdown (M42): a table, code and a choices block, in pieces.
    if (/\brich reply\b/i.test(last)) {
      return [
        '## Two options\n\n| Database | Good for |\n| --- | --- |\n',
        '| PostgreSQL | **many** users |\n| SQLite | one file |\n\n',
        '```sql\nselect count(*) from items; -- all\n```\n\n',
        '```choices\nWhich one do you want?\n- PostgreSQL\n- SQLite\n```',
      ];
    }
    return ['Mock reply', ' to: ', last];
  },
  // Agent runs. Agents that can change files write AGENT_NOTES.md, run the "check" task and
  // answer. Others look at the project's folders first, then answer; "long" in the task makes
  // that first step wait ~30 s so tests can stop the run while it is working.
  turn: (body): MockTurn => {
    // The orchestrator (M14): research and code reading in parallel, then a review of both.
    if (body.tools?.some((t) => t.name === 'propose_plan')) {
      const system = JSON.stringify(body.system ?? '');
      const idOf = (name: string) =>
        new RegExp(`([0-9a-f-]{36}) · ${name} ·`).exec(system)?.[1] ?? 'missing';
      return {
        text: 'Here is the plan.',
        toolUses: [
          {
            name: 'propose_plan',
            input: {
              summary: 'Look at the notes and the code at the same time, then review both.',
              steps: [
                {
                  title: 'Research the notes',
                  agent_id: idOf('Researcher'),
                  task: 'Find what the notes say.',
                  depends_on: [],
                },
                {
                  title: 'Read the code',
                  agent_id: idOf('Code reader'),
                  task: 'Read the code.',
                  depends_on: [],
                },
                {
                  title: 'Review',
                  agent_id: idOf('Reviewer'),
                  task: 'Review what the first two steps found.',
                  depends_on: [1, 2],
                },
              ],
            },
          },
        ],
      };
    }
    // Integrations (M35): list the items of a connected shop, add one, answer.
    const list = body.tools?.find((t) => t.name.endsWith('__list_items'))?.name;
    if (list) {
      const done = body.messages.flatMap((m) =>
        Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result') : [],
      ).length;
      const create = body.tools?.find((t) => t.name.endsWith('__create_item'))?.name;
      if (done === 0) return { toolUses: [{ name: list, input: {} }] };
      if (done === 1 && create) {
        return { toolUses: [{ name: create, input: { title: 'Added by the agent' } }] };
      }
      return { text: 'Mock agent answer: the shop is up to date.' };
    }
    // Workflow Studio (M18): drafts a small workflow.
    if (body.tools?.some((t) => t.name === 'submit_workflow')) {
      return {
        toolUses: [
          {
            name: 'submit_workflow',
            input: {
              code: [
                '// Counts the words in the input text.',
                "const input = JSON.parse(process.env.ACC_WORKFLOW_INPUT || 'null') ?? {};",
                "const words = String(input.text ?? '').split(/\\s+/).filter(Boolean).length;",
                "console.log('::result::' + JSON.stringify({ words }));",
                '',
              ].join('\n'),
              summary: 'Mock draft: counts the words in input.text.',
            },
          },
        ],
      };
    }
    // The independent reviewer (M15): approves, with one minor note.
    if (body.tools?.some((t) => t.name === 'submit_review')) {
      return {
        toolUses: [
          {
            name: 'submit_review',
            input: {
              verdict: 'approve',
              summary: 'Mock review: the change does what the task asks.',
              requirements: [{ requirement: 'Do the task', met: 'yes' }],
              findings: [{ severity: 'minor', file: null, text: 'Mock finding: wording.' }],
              risks: [],
              limitations: [],
            },
          },
        ],
      };
    }
    // Desktop control (M26): look, click, type, press Enter, answer.
    if (body.tools?.some((t) => t.name === 'desktop_click')) {
      const n = body.messages.flatMap((m) =>
        Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result') : [],
      ).length;
      if (n === 0) return { toolUses: [{ name: 'desktop_screenshot', input: {} }] };
      // A screen task from a chat (M52) that sends something: it asks first, even when watched.
      if (JSON.stringify(body.messages[0]?.content ?? '').includes('Send the weekly report')) {
        if (n === 1) {
          return {
            toolUses: [{ name: 'desktop_confirm', input: { about: 'Send the weekly report' } }],
          };
        }
        if (n === 2) {
          return { toolUses: [{ name: 'desktop_click', input: { x: 100, y: 50 } }] };
        }
        return { text: 'Mock screen answer: the weekly report is sent.' };
      }
      if (n === 1) {
        return {
          text: 'I will click the search box.',
          toolUses: [{ name: 'desktop_click', input: { x: 100, y: 50 } }],
        };
      }
      if (n === 2) return { toolUses: [{ name: 'desktop_type', input: { text: 'hello' } }] };
      if (n === 3) return { toolUses: [{ name: 'desktop_key', input: { combo: 'enter' } }] };
      return { text: 'Mock desktop answer: typed hello and pressed Enter.' };
    }
    // The web researcher (M27): one search, two pages at once, a report, an answer. The second
    // quote is not on its page, so the check marks it.
    if (body.tools?.some((t) => t.name === 'submit_report')) {
      const web = process.env.MOCK_WEB_URL ?? 'http://127.0.0.1:3197';
      const n = body.messages.flatMap((m) =>
        Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result') : [],
      ).length;
      if (n === 0) return { toolUses: [{ name: 'web_search', input: { query: 'bees crops' } }] };
      if (n === 1) {
        return {
          toolUses: [
            { name: 'read_web_page', input: { url: `${web}/pages/bees` } },
            { name: 'read_web_page', input: { url: `${web}/pages/other` } },
          ],
        };
      }
      if (n === 3) {
        return {
          toolUses: [
            {
              name: 'submit_report',
              input: {
                title: 'Bees and food crops',
                summary:
                  'Most leading food crops depend partly on pollinators; staple grains do not.',
                findings: [
                  {
                    claim: 'Most leading food crops depend partly on pollinators.',
                    confidence: 'high',
                    citations: [
                      {
                        source: 1,
                        quote:
                          'three quarters of the leading food crops depend at least in part on pollinators',
                      },
                    ],
                  },
                  {
                    claim: 'Wheat needs bees.',
                    confidence: 'low',
                    citations: [{ source: 2, quote: 'wheat is pollinated by bees' }],
                  },
                ],
                contradictions: [
                  {
                    about: 'Which crops need bees',
                    sources: [1, 2],
                    explanation: 'Grains are wind-pollinated.',
                  },
                ],
                source_ratings: [
                  { source: 1, rating: 4, reason: 'Dated, specific.' },
                  { source: 2, rating: 3, reason: 'Short page.' },
                ],
                open_questions: ['How much yield is lost without bees?'],
              },
            },
          ],
        };
      }
      return { text: 'Mock research answer: the report is ready.' };
    }
    const first = body.messages[0]?.content ?? '';
    const task = typeof first === 'string' ? first : JSON.stringify(first);
    const results = body.messages.flatMap((m) =>
      Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result') : [],
    ).length;
    if (body.tools?.some((t) => t.name === 'write_file')) {
      if (results === 0) {
        return {
          text: 'I will add the notes file.',
          toolUses: [
            {
              name: 'write_file',
              input: {
                // "workflow" in the task: a CI file, which makes the merge critical (M15).
                path: /workflow/i.test(task) ? '.github/workflows/agent.yml' : 'AGENT_NOTES.md',
                content: `Written by the agent for: ${task}\n`,
              },
            },
          ],
        };
      }
      if (results === 1) return { toolUses: [{ name: 'run_check', input: { name: 'check' } }] };
      return { text: 'Mock agent answer: added AGENT_NOTES.md; the check passed.' };
    }
    if (results === 0) {
      return {
        thinking: true,
        text: 'Let me look at the project first.',
        toolUses: [{ name: 'list_project_folders', input: {} }],
        ...(/\blong\b/i.test(task) ? { delayMs: 30_000 } : {}),
      };
    }
    return { text: 'Mock agent answer: the project has no linked folders yet.' };
  },
});
console.log(`mock anthropic listening on ${mock.url}`);
const stop = () => void mock.close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
