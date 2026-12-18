import type { MapChange } from './events.ts';
import { type Installation, type ItemPacket } from './assets.ts';
import type { Difficulty } from './game-settings.ts';
import { backpackSlots, readPartyMember, storePacket } from './party.ts';

export interface ViewPose {
  x: number;
  z: number;
  yaw: number;
  pitch: number;
  horizonY?: number;
}

export interface PartyMember {
  id: number;
  spriteId: number;
  name: string;
  gold: number;
  rations: number;
  equipment: (ItemPacket & { slot: number })[];
  stats?: MemberStats;
}

export interface Rating { value: number; max: number }
/** CHEST.C Chest_data: 24 item slots, gold (in tenths) and rations, as the chest holds them now. */
export interface ChestContents { slots: ItemPacket[]; gold: number; rations: number }
export interface MemberStats {
  sex: number;
  race: number;
  profession: number;
  level: number;
  portrait: number;
  bodyPicture?: number;
  conditions: number;
  training: number;
  experience: number;
  health: Rating;
  magic: Rating;
  attributes: Rating[];
  skills: Rating[];
  protection: number;
  damage: number;
  attacks?: number;
  spells?: Record<number, number>;
  languages?: number;
  growth?: { levelsPerAttack: number; health: number; magic: number; training: number; magical: boolean };
  schools?: number;
}

export const TORONTO_START = { x: 31, y: 76, yaw: -Math.PI / 2 };

export function newEventProgress() {
  return {
    switches: new Set<number>(),
    disabledChains: new Set<string>(),
    openDoors: new Set<number>(),
    lootedChests: new Set<number>(),
    inventory: new Map<number, number>(),
    hour: undefined as number | undefined,
    knownWords: undefined as Set<number> | undefined,
    dialogueHistory: undefined as Set<string> | undefined,
    disabledNpcs: undefined as Set<string> | undefined,
    npcPoses: undefined as Map<string, { x: number; y: number; yaw: number }> | undefined,
    npcEventSets: undefined as Map<string, number> | undefined,
    counters: undefined as Map<number, number> | undefined,
    packets: undefined as Map<number, ItemPacket[]> | undefined,
    merchantStocks: undefined as Map<number, ItemPacket[]> | undefined,
    chests: undefined as Map<number, ChestContents> | undefined,
    specialItems: undefined as number | undefined,
    backpacks: undefined as Map<number, ItemPacket[]> | undefined,
    unlockedChests: undefined as Set<number> | undefined,
    day: undefined as number | undefined,
    clockStep: undefined as number | undefined,
    campHours: undefined as number | undefined,
    lightSpell: undefined as { steps: number; strength: number } | undefined,
    /** SOUND.C located effects of the current map (saved with the game like SOUND_Get_located_effect_table_address). */
    locatedSounds: undefined as LocatedSound[] | undefined,
    /** EVENTS.C Current_map_music_nr when an event or script changed the map's music. */
    mapMusic: undefined as number | undefined,
    /** MAP.C Current_map_light_state when an event changed it (SAVELOAD.C Light_state). */
    lightState: undefined as number | undefined,
    automaps: undefined as Map<number, Uint8Array> | undefined,
    automapPoints: undefined as Set<number> | undefined,
    /** The furthest segment of the campaign reached (story-progress.ts), named in the saved games. */
    storySegment: undefined as number | undefined,
    /** Recent dialogue and story log entries shown in the journal (J). */
    journal: undefined as JournalEntry[] | undefined,
    /** User-pinned custom notes on 3D automap squares ("mapId:x:y" -> note). */
    automapNotes: undefined as Map<string, string> | undefined,
  };
}

export type JournalEntry = { text: string; speaker?: string; day?: number; hour?: number; mapId?: number };
export type LocatedSound = { sample: number; priority: number; volume: number; probability: number; frequency: number; x: number; y: number };

export function newGame() {
  return {
    location: null as ({ mapId: number } & ViewPose) | null,
    events: newEventProgress(),
    permanentChanges: new Map<string, MapChange>(),
    temporaryChanges: new Map<string, MapChange>(),
    party: undefined as PartyMember[] | undefined,
    // PARTY_DATA.Active_member: the id of the member who acts for the party; the party keeps its order.
    activeMember: undefined as number | undefined,
    formation: undefined as Map<number, number> | undefined,
    temporarySpells: undefined as Map<number, { type: number; strength: number; steps: number }[]> | undefined,
    departedMembers: undefined as Map<number, { member: PartyMember; backpack: ItemPacket[] }> | undefined,
    /** game-settings/difficulties; none means "Podle pravidel". */
    difficulty: undefined as Difficulty | undefined,
  };
}

export async function startOriginalGame(source: Installation) {
  const state = newGame();
  const { member, backpack } = await readPartyMember(source, 1);
  state.party = [member];
  for (const packet of backpack) storePacket(state.events, packet);
  state.events.backpacks = new Map([[member.id, backpackSlots(backpack)]]);
  state.events.hour = 8;
  state.events.day = 1;
  return state;
}

export type EventProgress = ReturnType<typeof newEventProgress>;
export type GameState = ReturnType<typeof newGame>;
