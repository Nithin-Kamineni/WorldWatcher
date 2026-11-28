import { memo } from 'react';
import Box from '@mui/material/Box';
import type { PlacedToken } from '../../types/token';

/** A screen-reader-only text view of the floor's tokens (checklist U6b).
 *
 * The map is a Konva canvas - a bitmap, so to assistive technology the whole board is one
 * blank element. This is the parallel DOM view: name, HP, temp HP, conditions, concentration
 * and whose turn it is, as a labelled list next to the stage. It is visually hidden, never
 * `display: none`, which would hide it from screen readers too.
 *
 * DM page only. On the player view the same list would read out every token, including the
 * ones fog is hiding from the players.
 *
 * CHEAP BY CONSTRUCTION. Every store write re-renders the map page (CLAUDE.md, performance
 * rules), and a token drag writes on every move, so this is memoised on a summary of exactly
 * the fields it reads. Positions are not among them: moving a token re-renders nothing here. */

const visuallyHiddenSx = {
  border: 0,
  clip: 'rect(0 0 0 0)',
  height: '1px',
  margin: '-1px',
  overflow: 'hidden',
  padding: 0,
  position: 'absolute',
  whiteSpace: 'nowrap',
  width: '1px',
} as const;

function describeToken(token: PlacedToken): string {
  const parts = [token.name || 'Unnamed token'];
  if (token.isCurrentTurn) parts.push('current turn');
  if (token.hp) parts.push(`HP ${token.hp.current} of ${token.hp.max}`);
  if (token.tempHp) parts.push(`${token.tempHp} temporary HP`);
  if (token.ac != null) parts.push(`AC ${token.ac}`);
  if (token.concentrating) parts.push('concentrating');
  if (token.effects.length > 0) parts.push(`conditions: ${token.effects.join(', ')}`);
  return parts.join(', ');
}

/** What the list renders, as one string - the memo comparator's key. */
function summarize(tokens: PlacedToken[]): string {
  return tokens.map((t) => `${t.id}\u0000${describeToken(t)}`).join('\u0001');
}

function MapTokenScreenReaderListImpl({ tokens, floorName }: { tokens: PlacedToken[]; floorName?: string }) {
  const label = floorName ? `Tokens on ${floorName}` : 'Tokens on this map';
  return (
    <Box component="section" aria-label={label} sx={visuallyHiddenSx}>
      {tokens.length === 0 ? (
        <p>No tokens on this floor.</p>
      ) : (
        <ul>
          {tokens.map((token) => (
            <li key={token.id}>{describeToken(token)}</li>
          ))}
        </ul>
      )}
    </Box>
  );
}

export const MapTokenScreenReaderList = memo(
  MapTokenScreenReaderListImpl,
  (prev, next) => prev.floorName === next.floorName && summarize(prev.tokens) === summarize(next.tokens),
);
