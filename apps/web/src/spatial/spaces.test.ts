import { describe, expect, it } from 'vitest';
import {
  explanation,
  findAgent,
  findSpace,
  findTask,
  matchByName,
  MAX_WINDOWS,
  parseSpace,
  spaceFor,
  withoutSpace,
} from './spaces.js';

const block = (json: string) => ['```space', json, '```'].join('\n');

describe('spaces (M48)', () => {
  it('reads a space block and refuses anything else', () => {
    expect(parseSpace('{"kind":"analytics"}')).toEqual({ kind: 'analytics' });
    expect(parseSpace('{"kind":"project","name":"Rondo"}')).toEqual({
      kind: 'project',
      name: 'Rondo',
    });
    expect(parseSpace('{"kind":"door"}')).toBeNull();
    expect(parseSpace('not json')).toBeNull();
    expect(parseSpace(`{"kind":"knowledge","query":"${'x'.repeat(200)}"}`)).toBeNull();
  });

  it('finds the space of a reply, and the reply without it', () => {
    const reply = `Here is your spending.\n\n${block('{"kind":"analytics"}')}\n`;
    expect(findSpace(reply)).toEqual({ kind: 'analytics' });
    expect(withoutSpace(reply)).toBe('Here is your spending.');
    expect(findSpace('No block here.')).toBeNull();
    expect(findSpace(`${block('{"kind":"nope"}')}`)).toBeNull();
    // Other code blocks stay.
    expect(withoutSpace('```ts\nconst a = 1;\n```')).toContain('const a = 1;');
  });

  const scene = [
    '```scene',
    '{"title":"A car","objects":[{"shape":"box","at":[0,0,0],"label":"Engine"}]}',
    '```',
  ].join('\n');

  it('puts an explanation in windows: one per heading, pictures and choices apart', () => {
    const e = explanation(
      [
        '# How a car works',
        '',
        '## In short',
        'It burns fuel.',
        '',
        scene,
        '',
        '**From fuel to movement**',
        '',
        '1. Tank',
        '2. Engine',
        '',
        '## The rest:',
        'Brakes.',
        '',
        '```choices',
        'What next?',
        '- The engine',
        '- The brakes',
        '```',
        '',
        block('{"kind":"explain"}'),
      ].join('\n'),
    );
    expect(e.title).toBe('How a car works');
    expect(e.windows.map((w) => w.title)).toEqual([
      'In short',
      'From fuel to movement',
      'The rest',
    ]);
    expect(e.windows[1]!.text).toContain('2. Engine');
    expect(e.pictures).toEqual([{ title: 'A car', text: scene, window: 0 }]);
    expect(e.choices).toContain('- The brakes');
    expect(JSON.stringify(e.windows)).not.toContain('```');
  });

  it('keeps the text before the first heading, and an unreadable picture as text', () => {
    const e = explanation('Intro.\n\n## Part\nText.\n\n```scene\nnot json\n```');
    expect(e.windows[0]).toEqual({ title: null, text: 'Intro.' });
    expect(e.pictures).toEqual([]);
    expect(e.windows[1]!.text).toContain('not json');
  });

  it('without headings, lets each picture close a window', () => {
    const e = explanation('First.\n\n```diagram\nA -> B\n```\n\nThen.\n\nMore.');
    expect(e.windows.map((w) => w.text)).toEqual(['First.', 'Then.\n\nMore.']);
    expect(e.pictures[0]!.window).toBe(0);
  });

  it('keeps at most eight windows', () => {
    const text = Array.from({ length: 20 }, (_, i) => `## Step ${i}\nText ${i}.`).join('\n\n');
    const e = explanation(text);
    expect(e.windows).toHaveLength(MAX_WINDOWS);
    expect(e.windows.at(-1)!.text).toContain('### Step 19');
  });

  it('opens an explanation by itself, but not every reply', () => {
    expect(spaceFor(`It burns fuel.\n\n${scene}`)).toEqual({ kind: 'explain', title: 'A car' });
    expect(spaceFor('## A\nx\n\n## B\ny\n\n## C\nz')).toEqual({ kind: 'explain' });
    expect(spaceFor('Just an answer.')).toBeNull();
    expect(spaceFor('## A\nx\n\n## B\ny')).toBeNull();
    // The space a reply names wins; something to act on stays in the conversation.
    expect(spaceFor(`${scene}\n\n${block('{"kind":"analytics"}')}`)).toEqual({
      kind: 'analytics',
    });
    expect(spaceFor(`Text.\n\n${scene}\n\n\`\`\`screen\n{"task":"x"}\n\`\`\``)).toBeNull();
  });

  it('matches a name the owner used, or nothing', () => {
    const items = [{ name: 'Rondo Planner' }, { name: 'Marketing' }, { name: 'Command Center' }];
    expect(matchByName(items, 'marketing')?.name).toBe('Marketing');
    expect(matchByName(items, 'rondo')?.name).toBe('Rondo Planner');
    expect(matchByName(items, 'the Rondo Planner app')?.name).toBe('Rondo Planner');
    expect(matchByName(items, 'commánd center')?.name).toBe('Command Center');
    expect(matchByName(items, 'garden')).toBeNull();
    expect(matchByName(items, '  ')).toBeNull();
  });

  it('opens a task or an agent by id from the world, or by the name said (M60)', () => {
    const id = '0e7c2a51-6a3c-4c1e-9a55-1f6c1b0e2d11';
    expect(parseSpace(`{"kind":"task","id":"${id}"}`)).toEqual({ kind: 'task', id });
    expect(parseSpace('{"kind":"task","id":"not-a-uuid"}')).toBeNull();
    const tasks = [
      { id: 'a', title: 'Fix the checkout bug' },
      { id: 'b', title: 'Write the release notes' },
    ];
    expect(findTask(tasks, { kind: 'task', id: 'b' })?.id).toBe('b');
    // An id that is not one of the owner's opens nothing, whatever the name says.
    expect(findTask(tasks, { kind: 'task', id: 'zzz', name: 'release notes' })).toBeNull();
    expect(findTask(tasks, { kind: 'task', name: 'the checkout' })?.id).toBe('a');
    expect(findTask(tasks, { kind: 'task' })).toBeNull();
    const agents = [
      { id: 'x', name: 'Developer' },
      { id: 'y', name: 'Researcher' },
    ];
    expect(findAgent(agents, { kind: 'agent', id: 'y' })?.name).toBe('Researcher');
    expect(findAgent(agents, { kind: 'agent', name: 'developer' })?.id).toBe('x');
  });
});
