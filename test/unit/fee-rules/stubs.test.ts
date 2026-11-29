import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { getEffectiveRule, listRuleVersions } from '../../../src/fee-rules/index.ts';
import { NotImplementedError } from '../../../src/shared/errors.ts';

const unusedDb = {} as Pool;

describe('fee-rule read stubs', () => {
  it('rejects_listRuleVersions_as_not_implemented', async () => {
    await expect(
      listRuleVersions(unusedDb, 'P1', { kind: 'all' }, { limit: 10, after: null }),
    ).rejects.toThrow(NotImplementedError);
  });

  it('rejects_getEffectiveRule_as_not_implemented', async () => {
    await expect(getEffectiveRule(unusedDb, 'P1', 'V1', new Date())).rejects.toThrow(
      NotImplementedError,
    );
  });
});
