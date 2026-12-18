/*
 * Monster decisions ported from COMBAT/MONLOGIC.C. At the start of each round a monster's tactic decides between an
 * offensive and a defensive action. Offensive actions try magic, long range and close range in a random order from
 * the capability table; close range without an adjacent enemy becomes a move towards the party. Defensive actions
 * flee from the top row or step back. Tactics may pick a target to stick to (Kizz the weakest enemy, AI anyone but
 * Tom) and react to their own damaging hits (Warniak conditions, the AI ending the fight).
 */
import type { Action, Combat, Fighter } from './combat.ts';

const COLUMNS = 6, ROWS = 5;
// GAME.H condition bits and masks.
const UNCONSCIOUS = 1, POISONED = 1 << 1, DISEASED = 1 << 2, LAMED = 1 << 4, FLEEING = 1 << 5, PANICKED = 1 << 8, ASLEEP = 1 << 9;
const INSANE = 1 << 10, IRRITATED = 1 << 11;
const MAGIC_MASK = UNCONSCIOUS | LAMED | IRRITATED | INSANE | PANICKED | FLEEING | ASLEEP;
const ATTACK_MASK = UNCONSCIOUS | LAMED | PANICKED | FLEEING | ASLEEP;
const FLEE_MASK = UNCONSCIOUS | LAMED | ASLEEP;
const END_MONSTER = 1 << 7;
// MAGIC.H spell targets.
const ONE_ENEMY = 8, ROW_ENEMIES = 16, ALL_ENEMIES = 32, ENEMY_TARGETS = ONE_ENEMY | ROW_ENEMIES | ALL_ENEMIES;
// MAGIC.C Spells_per_class: classes without spells cannot be a monster's casting class.
const SPELLS_PER_CLASS = [21, 11, 10, 15, 0, 4, 0];
const COMBAT_AREA = 1 << 5;
const MAGIC = 1, CLOSE = 2, LONG = 4;
// Select_offensive_monster_action: 6/16 magic, 4/16 close range, 6/16 long range.
const CAPABILITY_TABLE = [MAGIC, MAGIC, MAGIC, MAGIC, MAGIC, MAGIC, CLOSE, CLOSE,
  LONG, LONG, LONG, LONG, LONG, LONG, CLOSE, CLOSE];
// MONLOGIC.C Tactic_table: the tactic number in the character data minus one.
const DEFAULT = 0, RINRII = 1, KIZZ = 2, WARNIAK_1 = 3, WARNIAK_2 = 4, WARNIAK_3 = 5, KRITHA = 6, MAGE = 7, AI = 8;

const rowOf = (cell: number) => Math.floor(cell / COLUMNS);
const columnOf = (cell: number) => cell % COLUMNS;

/** MONLOGIC.C Select_monster_action; `planned` holds the squares other monsters move to this round. */
export function chooseMonsterAction(combat: Combat, monster: Fighter, planned: Set<number>): Action {
  // COMBAT.C FROZEN_TEMP_EFFECT sets LAMED, which blocks all actions without failing.
  if (monster.frozen || conditions(monster) & (UNCONSCIOUS | LAMED | FLEEING | ASLEEP)) return { kind: 'wait' };
  const tactic = Math.max(0, monster.tactic - 1);
  const offensive = monster.flags & END_MONSTER ? true : decide(combat, monster, tactic);
  if (!offensive) return retreatAction(combat, monster, planned) ?? { kind: 'wait' };
  // An offensive monster keeps its target while that one is still on the field, else its tactic picks a new one.
  let target = monster.target ? combat.fighters.find(other => other.key === monster.target) : undefined;
  if (!target || !combat.living(target)) {
    target = tactic === KIZZ ? weakestEnemy(combat, monster) : tactic === AI ? anyoneButTom(combat, monster) : undefined;
    monster.target = target?.key;
  }
  return offensiveAction(combat, monster, planned, target) ?? { kind: 'wait' };
}

/** Kizz_target_select: the enemy with the fewest life points, the first such square counting row by row. */
function weakestEnemy(combat: Combat, monster: Fighter) {
  return enemiesOf(combat, monster).sort((a, b) => a.cell - b.cell)
    .reduce<Fighter | undefined>((weakest, other) => !weakest || health(other).value < health(weakest).value ? other : weakest, undefined);
}

/** AI_target_select: any enemy in long range except the first party member (Tom). */
function anyoneButTom(combat: Combat, monster: Fighter) {
  const tom = combat.party()[0];
  const targets = enemiesOf(combat, monster).filter(other => other !== tom).sort((a, b) => a.cell - b.cell);
  return targets.length ? targets[combat.roll(targets.length)] : undefined;
}

/** The tactic's Attack_result after a monster's hit did damage: a condition, or 'ended' when the AI stops fighting. */
export function monsterAttackResult(combat: Combat, attacker: Fighter, defender: Fighter): 'ended' | undefined {
  const tactic = Math.max(0, attacker.tactic - 1);
  const afflict = (choices: number[]) => {
    // Probe(10, 100) succeeds on rand() % 100 <= 10.
    if (combat.roll(100) > 10) return;
    defender.character.stats!.conditions |= choices[choices.length > 1 ? combat.roll(choices.length) : 0];
  };
  switch (tactic) {
    case WARNIAK_1: afflict([PANICKED]); break;
    case WARNIAK_2: afflict([PANICKED, POISONED]); break;
    case WARNIAK_3: afflict([DISEASED, INSANE, POISONED]); break;
    case AI: {
      // AI_attack_result: the fight ends once no more than max(1, members − 2) party members are alive.
      const party = combat.party();
      const alive = party.filter(member => !(conditions(member) & UNCONSCIOUS) && health(member).value > 0).length;
      if (alive <= Math.max(1, party.length - 2)) return 'ended';
    }
  }
}

function conditions(fighter: Fighter) { return fighter.character.stats!.conditions; }
function health(fighter: Fighter) { return fighter.character.stats!.health; }
function enemiesOf(combat: Combat, fighter: Fighter) {
  return combat.standing().filter(other => other.side !== fighter.side);
}
function monstersLeft(combat: Combat) { return combat.standing().filter(other => other.side === 'monster').length; }

/** Default_decider and the special deciders: true for an offensive action. */
function decide(combat: Combat, monster: Fighter, tactic: number): boolean {
  switch (tactic) {
    case RINRII: return monstersLeft(combat) === combat.monsterCount;
    case KRITHA: {
      if (monstersLeft(combat) < combat.standing().filter(other => other.side === 'party').length) return false;
      return Math.trunc(health(monster).value * 100 / monster.stats.health.max) >= (rowOf(monster.cell) + 1) * 25;
    }
    case MAGE:
      if (monster.character.stats!.magic.value) return rowOf(monster.cell) < 2;
      return decide(combat, monster, DEFAULT);
    default: {
      const global = 100 - Math.trunc(monstersLeft(combat) * 100 / combat.monsterCount);
      const local = 100 - Math.trunc(health(monster).value * 100 / Math.max(1, monster.stats.health.max));
      return Math.trunc((global + local) / 2) < monster.morale;
    }
  }
}

/** Select_offensive_monster_action: try the capabilities in a random order until one gives an action. */
function offensiveAction(combat: Combat, monster: Fighter, planned: Set<number>, target?: Fighter): Action | undefined {
  let capabilities = CLOSE | LONG | (monster.magicCapable ? MAGIC : 0);
  // The original draws until it hits a capability left; a fixed random source falls back to table order.
  for (let draws = 0; capabilities; draws++) {
    const capability = draws < 64 ? CAPABILITY_TABLE[combat.roll(16)]
      : CAPABILITY_TABLE.find(entry => capabilities & entry)!;
    if (!(capabilities & capability)) continue;
    capabilities &= ~capability;
    const action = capability === MAGIC ? magicalAttack(combat, monster, target)
      : capability === LONG ? longRangeAttack(combat, monster, target) : closeRangeAttack(combat, monster, planned, target);
    if (action) return action;
  }
}

/** Try_magical_attack: a spell of the monster's first spell class at a random enemy, the fuller row or everyone. */
function magicalAttack(combat: Combat, monster: Fighter, target?: Fighter): Action | undefined {
  const stats = monster.character.stats!;
  if (conditions(monster) & MAGIC_MASK || !stats.magic.value) {
    monster.magicCapable = false;
    return;
  }
  const schools = stats.schools ?? 0;
  const spellClass = SPELLS_PER_CLASS.findIndex((count, index) => count && schools & (1 << index));
  const spells = spellClass < 0 ? [] : monster.spells.filter(spell => Math.floor((spell.id - 1) / 30) === spellClass
    && spell.contexts & COMBAT_AREA && spell.cost && spell.target & ENEMY_TARGETS);
  if (!spells.length) {
    monster.magicCapable = false;
    return;
  }
  if (target) {
    // A given target: a spell for one enemy at it, else one for its row, else one for everyone.
    for (const mask of [ONE_ENEMY, ROW_ENEMIES, ALL_ENEMIES]) {
      const fitting = spells.filter(spell => spell.target & mask);
      if (!fitting.length) continue;
      const spell = fitting[combat.roll(fitting.length)];
      if (mask === ONE_ENEMY) return { kind: 'cast', spell: spell.id, cell: target.cell };
      if (mask === ROW_ENEMIES) return { kind: 'cast', spell: spell.id, cell: rowOf(target.cell) * COLUMNS };
      return { kind: 'cast', spell: spell.id };
    }
  }
  // Choose_monster_spell picks evenly among the spells with any enemy target.
  const spell = spells[combat.roll(spells.length)];
  const party = enemiesOf(combat, monster);
  switch (spell.target) {
    case ONE_ENEMY: {
      // Select_random_enemy counts the enemies square by square.
      const cells = party.map(other => other.cell).sort((a, b) => a - b);
      return { kind: 'cast', spell: spell.id, cell: cells[combat.roll(cells.length)] };
    }
    case ROW_ENEMIES: {
      const count = (row: number) => party.filter(other => rowOf(other.cell) === row).length;
      return { kind: 'cast', spell: spell.id, cell: (count(3) > count(4) ? 3 : 4) * COLUMNS };
    }
    case ALL_ENEMIES: return { kind: 'cast', spell: spell.id };
  }
  return { kind: 'cast', spell: spell.id };
}

/** Try_long_range_attack: with a loaded long range weapon, a random enemy anywhere. */
function longRangeAttack(combat: Combat, monster: Fighter, target?: Fighter): Action | undefined {
  if (conditions(monster) & ATTACK_MASK) return;
  // Try_long_range_attack: a long range weapon without ammunition makes the monster look for another weapon.
  if (!combat.canShoot(monster) && combat.attackKind(monster) === 'ranged') combat.rearm(monster);
  if (!combat.canShoot(monster)) return;
  if (target) return target.side !== monster.side ? { kind: 'ranged', cell: target.cell } : undefined;
  const cells = enemiesOf(combat, monster).map(other => other.cell).sort((a, b) => a - b);
  if (cells.length) return { kind: 'ranged', cell: cells[combat.roll(cells.length)] };
}

/** Try_close_range_attack and Select_close_range_target: an adjacent enemy, else a move towards the party. */
function closeRangeAttack(combat: Combat, monster: Fighter, planned: Set<number>, target?: Fighter): Action | undefined {
  if (conditions(monster) & ATTACK_MASK) return;
  // Try_close_range_attack: no damage at all makes the monster look for a weapon.
  if (!combat.hasCloseWeapon(monster) && monster.stats.damage <= 0) combat.rearm(monster);
  if (!combat.hasCloseWeapon(monster) && monster.stats.damage <= 0) return;
  const adjacent = enemiesOf(combat, monster).map(other => other.cell).filter(cell =>
    Math.max(Math.abs(rowOf(cell) - rowOf(monster.cell)), Math.abs(columnOf(cell) - columnOf(monster.cell))) === 1)
    .sort((a, b) => a - b);
  if (target && adjacent.includes(target.cell)) return { kind: 'melee', cell: target.cell };
  if (adjacent.length) return { kind: 'melee', cell: adjacent[combat.roll(adjacent.length)] };
  if (target) return offensiveMove(combat, monster, columnOf(target.cell), planned);
  // Get_party_targets: party members in rows 3 and 4.
  const targets = combat.standing().filter(other => other.side === 'party' && rowOf(other.cell) >= 3)
    .map(other => other.cell).sort((a, b) => a - b);
  const column = targets.length ? columnOf(targets[combat.roll(targets.length)]) : undefined;
  return offensiveMove(combat, monster, column, planned);
}

/** Make_offensive_move: step down towards the party row by row, sideways towards the target column. */
function offensiveMove(combat: Combat, monster: Fighter, target: number | undefined, planned: Set<number>) {
  const free = new Set(combat.movementRange(monster).filter(cell => !planned.has(cell)));
  let x = columnOf(monster.cell), y = rowOf(monster.cell), steps = 0;
  const horizontal = (column: number, row: number) => {
    const left = column > 0 && free.has(row * COLUMNS + column - 1);
    const right = column < COLUMNS - 1 && free.has(row * COLUMNS + column + 1);
    if (target !== undefined) return target < column ? (left ? column - 1 : column) : (right ? column + 1 : column);
    if (combat.roll(100) >= 50) return left ? column - 1 : right ? column + 1 : column;
    return right ? column + 1 : left ? column - 1 : column;
  };
  while (steps < combat.moveCount(monster)) {
    const cell = y * COLUMNS + x;
    if (y >= 3) {
      const nx = horizontal(x, y);
      if (nx === x) break;
      x = nx;
    } else if (free.has(cell + COLUMNS)) y++;
    else {
      const below = horizontal(x, y + 1);
      if (below !== x) { x = below; y++; } else {
        const beside = horizontal(x, y);
        if (beside === x) break;
        x = beside;
      }
    }
    free.delete(cell);
    steps++;
  }
  return steps ? { kind: 'move' as const, cell: y * COLUMNS + x } : undefined;
}

/** MONLOGIC.C Select_defensive_monster_action and COMBAT.C Select_panicked_action (a panicked party member): flee
 *  from the own edge row (monsters the top one, the party the bottom one) unless unconscious, lamed or asleep, else
 *  back away towards it, a step at a time up to the number of moves: straight back, else diagonally back, else
 *  sideways (Make_defensive_horizontal_move), never onto a square already left. */
export function retreatAction(combat: Combat, fighter: Fighter, planned: ReadonlySet<number>): Action | undefined {
  const back = fighter.side === 'party' ? 1 : -1, edge = fighter.side === 'party' ? ROWS - 1 : 0;
  if (rowOf(fighter.cell) === edge && !(conditions(fighter) & FLEE_MASK)) return { kind: 'flee' };
  const free = new Set(combat.movementRange(fighter).filter(cell => !planned.has(cell)));
  if (!free.size) return;
  let x = columnOf(fighter.cell), y = rowOf(fighter.cell), steps = 0;
  // Make_defensive_horizontal_move: left or right at random, the other side if blocked.
  const horizontal = (column: number, row: number) => {
    const left = column > 0 && free.has(row * COLUMNS + column - 1);
    const right = column < COLUMNS - 1 && free.has(row * COLUMNS + column + 1);
    if (combat.roll(100) >= 50) return left ? column - 1 : right ? column + 1 : column;
    return right ? column + 1 : left ? column - 1 : column;
  };
  while (steps < combat.moveCount(fighter) && y !== edge) {
    const cell = y * COLUMNS + x;
    if (free.has(cell + back * COLUMNS)) y += back;
    else {
      const behind = horizontal(x, y + back);
      if (behind !== x) { x = behind; y += back; } else {
        const beside = horizontal(x, y);
        if (beside === x) break;
        x = beside;
      }
    }
    free.delete(cell);
    steps++;
  }
  return steps ? { kind: 'move', cell: y * COLUMNS + x } : undefined;
}
