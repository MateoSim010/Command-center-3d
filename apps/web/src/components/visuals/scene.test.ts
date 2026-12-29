import { describe, expect, it } from 'vitest';
import { describeScene, MAX_SCENE_OBJECTS, modelKind, parseScene } from './scene.js';

describe('3D scenes (M44)', () => {
  it('reads a scene with defaults, and refuses what it cannot check', () => {
    const s = parseScene(
      '{"objects":[{"shape":"box","label":"Desk"}],"arrows":[{"from":[0,0,0],"to":[1,0,0]}]}',
    );
    expect(s?.objects[0]).toMatchObject({ shape: 'box', at: [0, 0, 0], label: 'Desk' });
    expect(parseScene('{"objects":[]}')).toBeNull();
    expect(parseScene('{"objects":[{"shape":"teapot"}]}')).toBeNull();
    expect(parseScene('{"objects":[{"shape":"box","at":[0,0,1e9]}]}')).toBeNull();
    expect(parseScene('{"objects":[{"shape":"box","color":"#ff0000"}]}')).toBeNull();
    const many = Array.from({ length: MAX_SCENE_OBJECTS + 1 }, () => ({ shape: 'sphere' }));
    expect(parseScene(JSON.stringify({ objects: many }))).toBeNull();
    expect(parseScene('{"objects":[{"shape":"box"')).toBeNull();
  });

  it('describes the parts in words', () => {
    const s = parseScene(
      '{"objects":[{"shape":"sphere","at":[1,2,3],"label":"Sun"}],"arrows":[{"from":[0,0,0],"to":[1,2,3],"label":"Light"}]}',
    )!;
    expect(describeScene(s)).toEqual(['Sun (sphere, 1, 2, 3)', 'Light: 0, 0, 0 → 1, 2, 3']);
  });

  it('knows which files are 3D models', () => {
    expect(modelKind('Chair.GLB')).toBe('glb');
    expect(modelKind('a/b/part.stl')).toBe('stl');
    expect(modelKind('mesh.obj')).toBe('obj');
    expect(modelKind('scene.gltf')).toBe('gltf');
    expect(modelKind('notes.md')).toBeNull();
    expect(modelKind('model.fbx')).toBeNull();
  });
});
