/**
 * Disk persistence for save games. The engine produces/consumes SaveGame
 * snapshots (see core/save.ts); this thin layer handles the filesystem so the
 * simulation itself stays platform-free.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import type { SaveGame } from '../core/save.js';
import type { Engine } from '../engine.js';

export function writeSaveFile(engine: Engine, filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(engine.snapshot()), 'utf8');
}

export function readSaveFile(filePath: string): SaveGame {
  return JSON.parse(readFileSync(filePath, 'utf8')) as SaveGame;
}

/** Restore an engine (already init()ed with the same seed) from a file. */
export function loadSaveFile(engine: Engine, filePath: string): void {
  engine.restore(readSaveFile(filePath));
}
