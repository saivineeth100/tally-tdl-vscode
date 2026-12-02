/**
 * Unit tests for blockUtils: BLOCK_OPENERS, BLOCK_ENDERS, isMatchingBlockEnder,
 * isInsertCollectionObject, getSetTargetDotsCount, and isSetTarget.
 */
import { describe, it, expect } from 'vitest';
import { Parser } from '../../core/parser/parser';
import {
    BLOCK_OPENERS,
    BLOCK_ENDERS,
    isMatchingBlockEnder,
    isInsertCollectionObject,
    getSetTargetDotsCount,
    isSetTarget
} from '../../utils/blockUtils';

describe('blockUtils', () => {
    it('maps procedural block openers and matches all canonical and alias enders', () => {
        expect(BLOCK_OPENERS['IF']).toBe('ENDIF');
        expect(BLOCK_OPENERS['SWITCH']).toBe('END SWITCH');
        expect(BLOCK_OPENERS['STARTMSGBOX']).toBe('END MSG BOX');

        expect(BLOCK_ENDERS.has('ENDIF')).toBe(true);
        expect(BLOCK_ENDERS.has('ENDSWITCH')).toBe(true);
        expect(BLOCK_ENDERS.has('ENDMSG')).toBe(true);
        expect(BLOCK_ENDERS.has('ELSE')).toBe(true);
        expect(BLOCK_ENDERS.has('CASE')).toBe(true);
        expect(BLOCK_ENDERS.has('DEFAULT')).toBe(true);

        expect(isMatchingBlockEnder('IF', 'ENDIF')).toBe(true);
        expect(isMatchingBlockEnder('FOREACH', 'ENDFOR')).toBe(true);
        expect(isMatchingBlockEnder('WALKCOLLECTION', 'ENDWALK')).toBe(true);
        expect(isMatchingBlockEnder('STARTMSGBOX', 'ENDMSG')).toBe(true);
        expect(isMatchingBlockEnder('STARTPROGRESS', 'ENDPROGRESS')).toBe(true);
        expect(isMatchingBlockEnder('IF', 'ENDWHILE')).toBe(false);
    });

    it('detects INSERT COLLECTION OBJECT and SET TARGET dot counts from AST statements', () => {
        const tdl = `[Function: BlockTest]
    10 : INSERT COLLECTION OBJECT : LedgerEntries
    20 : SET TARGET : .
    30 : SET TARGET : ..
    40 : SET TARGET`;
        const stmts = new Parser(tdl).parse().definitions[0].statements;

        expect(isInsertCollectionObject(stmts[0])).toBe(true);
        expect(isSetTarget(stmts[0])).toBe(false);

        expect(isSetTarget(stmts[1])).toBe(true);
        expect(getSetTargetDotsCount(stmts[1])).toBe(1);

        expect(isSetTarget(stmts[2])).toBe(true);
        expect(getSetTargetDotsCount(stmts[2])).toBe(2);

        expect(isSetTarget(stmts[3])).toBe(true);
        expect(getSetTargetDotsCount(stmts[3])).toBe(0);
    });
});
