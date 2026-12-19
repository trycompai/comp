import { describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

interface RequirementRecord {
  id: string;
  frameworkId: string;
  name: string;
  description: string;
  identifier: string;
  createdAt?: string;
  updatedAt?: string;
}

interface ControlTemplateRecord {
  id: string;
  name: string;
  description: string;
}

interface RelationRecord {
  A: string;
  B: string;
}

const ISO_27001_2022_FRAMEWORK_ID = 'frk_681ecc34e85064efdbb76993';
const SEED_DIR = import.meta.dir;

function loadJson<T>(relativePath: string): T {
  const fullPath = path.join(SEED_DIR, relativePath);
  const raw = fs.readFileSync(fullPath, 'utf-8').replace(/^\uFEFF/, '');
  return JSON.parse(raw) as T;
}

const TIMESTAMP_PATTERN =
  /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)$/;

describe('ISO 27001:2022 framework seed data (#3613)', () => {
  const requirements = loadJson<RequirementRecord[]>(
    'primitives/FrameworkEditorRequirement.json',
  );
  const controls = loadJson<ControlTemplateRecord[]>(
    'primitives/FrameworkEditorControlTemplate.json',
  );
  const relations = loadJson<RelationRecord[]>(
    'relations/_FrameworkEditorControlTemplateToFrameworkEditorRequirement.json',
  );

  const isoReqs = requirements.filter(
    (req) => req.frameworkId === ISO_27001_2022_FRAMEWORK_ID,
  );
  const isoReqById = new Map(isoReqs.map((req) => [req.id, req]));
  const isoIdentifiers = new Set(isoReqs.map((req) => req.identifier.trim()));
  const controlIds = new Set(controls.map((ctrl) => ctrl.id));
  const requirementIds = new Set(requirements.map((req) => req.id));

  it('includes all 121 ISO 27001:2022 requirements including mandatory clauses 6.2 and 6.3 and all 93 Annex A controls', () => {
    expect(isoReqs.length).toBe(121);
    expect(isoIdentifiers.has('6.2')).toBe(true);
    expect(isoIdentifiers.has('6.3')).toBe(true);

    const annexIdentifiers = [...isoIdentifiers].filter((id) =>
      id.startsWith('A.'),
    );
    expect(annexIdentifiers.length).toBe(93);

    const clauseIdentifiers = [...isoIdentifiers].filter(
      (id) => !id.startsWith('A.'),
    );
    expect(clauseIdentifiers.length).toBe(28);
  });

  it('has valid requirement shapes and no duplicate requirement IDs', () => {
    const seenIds = new Set<string>();
    for (const req of isoReqs) {
      expect(seenIds.has(req.id)).toBe(false);
      seenIds.add(req.id);
      expect(req.id.length).toBeGreaterThan(0);
      expect(req.name.trim().length).toBeGreaterThan(0);
      expect(req.description.trim().length).toBeGreaterThan(0);
      expect(req.identifier.trim().length).toBeGreaterThan(0);
      if (req.createdAt) {
        expect(TIMESTAMP_PATTERN.test(req.createdAt)).toBe(true);
      }
      if (req.updatedAt) {
        expect(TIMESTAMP_PATTERN.test(req.updatedAt)).toBe(true);
      }
    }
  });

  it('has no duplicate or dangling control-to-requirement relation pairs', () => {
    const seenPairs = new Set<string>();
    for (const rel of relations) {
      expect(controlIds.has(rel.A)).toBe(true);
      expect(requirementIds.has(rel.B)).toBe(true);
      const key = `${rel.A}::${rel.B}`;
      expect(seenPairs.has(key)).toBe(false);
      seenPairs.add(key);
    }
  });

  it('replaces outdated 2013 Annex A references with ISO 27001:2022 numbers and connects clauses 6.2 and 6.3', () => {
    const isoLinksFor = (controlId: string) =>
      relations
        .filter((rel) => rel.A === controlId && isoReqById.has(rel.B))
        .map((rel) => isoReqById.get(rel.B)!.identifier.trim())
        .sort();

    // Asset Inventory -> A.5.9
    expect(isoLinksFor('frk_ct_683f42c71eea99f22f9df060')).toEqual(['A.5.9']);
    // Acceptable Use -> A.5.10
    expect(isoLinksFor('frk_ct_68407c9513000617776104c7')).toEqual(['A.5.10']);
    // Security Incident Management -> A.5.24 - A.5.28
    expect(isoLinksFor('frk_ct_683f47cc2faa426603d6bee8')).toEqual([
      'A.5.24',
      'A.5.25',
      'A.5.26',
      'A.5.27',
      'A.5.28',
    ]);
    // Business Continuity & ICT Readiness -> A.5.29, A.5.30
    expect(isoLinksFor('frk_ct_69e639b9d5ced482c12ae932')).toEqual([
      'A.5.29',
      'A.5.30',
    ]);
    // Standard Operating Procedures (SOPs) -> A.5.37
    expect(isoLinksFor('frk_ct_683f4ef6c6a5481a377be413')).toEqual(['A.5.37']);

    // Newly added mandatory clauses 6.2 and 6.3 are mapped to appropriate controls
    expect(isoLinksFor('frk_ct_683f3ecd42e62fde624c59c1')).toContain('6.2');
    expect(isoLinksFor('frk_ct_683f4c30e2d3f1117fa58e13')).toContain('6.3');
  });

  it('does not retain broad catch-all mappings across ISO 27001:2022 controls', () => {
    const countsByControl = new Map<string, number>();
    for (const rel of relations) {
      if (!isoReqById.has(rel.B)) continue;
      countsByControl.set(rel.A, (countsByControl.get(rel.A) ?? 0) + 1);
    }

    const maxLinks = Math.max(...countsByControl.values());
    expect(maxLinks).toBeLessThanOrEqual(20);
  });
});
