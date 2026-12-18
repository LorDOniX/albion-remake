# Nastavení hry

Každý soubor JSON v této složce obsahuje aktuální konfiguraci jedné oblasti hry. Hodnoty odpovídají původní hře. Hra je načte při startu přes `src/game-settings.ts`. Ve vývojovém serveru se úprava projeví po obnovení stránky.

| Soubor | Obsah |
| --- | --- |
| [leveling.json](leveling.json) | úrovně, zkušenosti potřebné na další úroveň, počet útoků |
| [characters.json](characters.json) | postavy družiny: vlastnosti, dovednosti, životy, magie, růst za úroveň, kouzla |
| [monsters.json](monsters.json) | monstra: vlastnosti, životy, poškození, zbroj, odměna, morálka, kouzla |
| [combat.json](combat.json) | pravidla boje: rozptyl poškození, pohyb, ústup monster |
| [spells.json](spells.json) | pravidla magie a kouzla: cena v magických bodech, úroveň, poškození, léčení |
| [potions.json](potions.json) | lektvary: kolik procent životů nebo magie obnoví, co léčí |
| [items.json](items.json) | předměty: poškození, ochrana, bonusy, cena, váha, šance na rozbití |
| [survival.json](survival.json) | odpočinek, únava, jed, nemoc, pasti |
| [economy.json](economy.json) | výkup u obchodníků, ceny léčitelů |
| [difficulties/](difficulties) | obtížnosti: vrstvy nastavení přes ostatní soubory |

Postavy, monstra, předměty, kouzla a lektvary pocházejí z původních datových souborů hry. Hodnoty z JSON je přepisují. Ve veřejném repozitáři jsou soubory `characters.json`, `monsters.json` a `items.json` prázdné (`{}`), takže hra čte hodnoty přímo z uživatelovy instalace (`XLDLIBS`); k úpravám si je lze vyexportovat ze své kopie skriptem níže. Pravidla z ostatních souborů byla dřív konstantami v kódu.

**Uložené hry:** hra ukládá statistiky postav družiny do uložené pozice. Změna v `characters.json` se proto projeví u nové hry, u nově přijaté postavy nebo po importu, ne u postav v již rozehrané hře. Ostatní soubory, včetně monster, předmětů, kouzel a pravidel, platí okamžitě i pro uložené hry.

## Obnovení původních hodnot

```sh
node tools/export-game-settings.mjs [cesta/k/XLDLIBS]
```

Skript znovu vytvoří `characters.json`, `monsters.json`, `items.json`, `potions.json` a v `spells.json` jména, ceny a úrovně kouzel. Pravidla a účinky kouzel ve `spells.json` ponechá. Soubory s pravidly (`leveling`, `combat`, `survival`, `economy`) nemění. Bez cesty čte `original-game-czech-language/XLDLIBS`. Test `game-settings hold the values of the original game files` ověřuje, že JSON odpovídá původním datům. Pokud hodnoty záměrně změníte, tento test selže a je potřeba ho upravit.

## Obtížnosti

Obtížnost se volí při nové hře a ukládá se s pozicí. V rozehrané hře ji jde kdykoli změnit v hlavní nabídce v okně **Možnosti** (také během boje). Změna platí ihned a uloží se s další pozicí. Soubory jsou ve složce [difficulties](difficulties). Každý obsahuje `name` (název v nabídce), `description` (popis zobrazený po najetí myší), jejich anglické verze `nameEn` a `descriptionEn` (pro anglickou hru) a `settings`. Část `settings` se slučuje přes soubory z této složky: objekty klíč po klíči, pole a jednoduché hodnoty se nahradí.

| Obtížnost | Útok monster | Útočná kouzla družiny | Léčivá kouzla | Zkušenosti | Léčivé lektvary (zelený / tyrkysový / modrý) | Lektvary magie (červený / fialový / modrý) |
| --- | --- | --- | --- | --- | --- | --- |
| Jednoduchá (`easy.json`) | 50 % | 150 % | 200 % | 250 % | 60 / 100 / 100 % | 40 / 75 / 100 % |
| Normální (`normal.json`) | 75 % | 125 % | 150 % | 150 % | 40 / 70 / 100 % | 30 / 55 / 80 % |
| Podle pravidel (`rules.json`, výchozí) | 100 % | 100 % | 100 % | 100 % | 25 / 50 / 75 % | 20 / 40 / 60 % |

Stimulační nápoj obnoví 80 % životů na jednoduché obtížnosti, 60 % na normální a 40 % podle pravidel.

Hry uložené před zavedením obtížností a hry spuštěné odkazem na mapu nebo importem DOS pozice se hrají podle pravidel. Do `settings` lze dát cokoli z ostatních souborů, například:

```json
"settings": {
  "monsters": { "12": { "health": { "value": 60, "max": 60 }, "damage": 10 } },
  "spells": { "spells": { "9": { "cost": 3 } } },
  "survival": { "poisonDamagePerHour": { "min": 1, "max": 3 } }
}
```

Novou obtížnost do nabídky přidáte souborem v `difficulties/` a záznamem v `DIFFICULTIES` v `src/game-settings.ts`. Seznam kouzel postavy (`spells`) je pole, takže ho přepis nahradí celý.

## Společné názvy

**Vlastnosti** (`attributes`): `strength` síla, `intelligence` inteligence, `dexterity` obratnost, `speed` rychlost, `stamina` výdrž, `luck` štěstí, `magicResistance` odolnost vůči magii, `magicTalent` magický talent, `age` věk.

**Dovednosti** (`skills`): `closeCombat` boj zblízka, `rangedCombat` boj na dálku, `criticalHit` kritický zásah, `lockPicking` otevírání zámků.

**Stavy**: `unconscious` bezvědomí, `poisoned` otrava, `diseased` nemoc, `exhausted` vyčerpání, `lamed` ochromení, `fleeing` útěk, `drunk` opilost, `blind` slepota, `panic` panika, `asleep` spánek, `insane` šílenství, `irritated` podráždění.

Hodnocení mají tvar `{ "value": aktuální, "max": maximum }`. U vlastností a dovedností postav je `max` hranice, kam je lze vycvičit.

## leveling.json

- `maxLevel`: nejvyšší úroveň.
- `experiencePercent`: kolik procent zkušeností družina dostane za boje a za události příběhu.
- `professions.<id>.levelStartExperience`: základ zkušeností povolání.
- `levelFactor`: zkušenosti potřebné k postupu z úrovně L jsou `levelStartExperience × max(1, ⌊multiplier · L² / 100⌋ + L − offset)`. Pro pilota (25) to je například L1 → 25, L10 → 3025, L20 → 12 650.
- `maxAttacksPerRound`: strop útoků za kolo. Postava má `⌊úroveň / levelsPerAttack⌋` útoků, nejméně jeden.
- `intelligencePerMagicPointPerLevel`: maximum magie po postupu je `(magicPerLevel + ⌊inteligence / tato hodnota⌋) × úroveň`.

Maximum životů po postupu je `úroveň × healthPerLevel`. Hodnoty `healthPerLevel`, `magicPerLevel`, `trainingPerLevel` a `levelsPerAttack` má každá postava v `characters.json` pod `growth`. Aktuální životy a magie se při postupu nezvyšují.

## characters.json a monsters.json

Klíčem je číslo postavy (PRTCHAR) nebo monstra (MONCHAR). `name` slouží jen pro orientaci a hra ho nečte. Ostatní pole: `level`, `experience`, `training` (výcvikové body), `gold`, `rations`, `attacks` (útoky za kolo), `health`, `magic`, `protection` (vlastní ochrana bez výbavy), `damage` (vlastní poškození bez zbraně), `attributes`, `skills` a `spells` (`strength` 0–10 000 je síla kouzla v setinách procenta). Postavy mají navíc `growth`. Monstra mají navíc `experienceReward` (zkušenosti za zabití, které se dělí mezi přeživší členy) a `morale` (při 100 nikdy neustoupí).

U monster určuje `health.value` jejich životy v boji. `max` je jen limit editoru. Podobně se v boji jako maximum magie použije `magic.value`. Výbava monster (zbraně) přičítá další poškození a ochranu podle `items.json`.

## combat.json

- `monsterDamagePercent`: kolik procent poškození způsobí družině monstra útoky, kritickými zásahy, útočnými kouzly a vysáváním. Zásah, který by zranil, ubere nejméně 1 bod. Okamžité vyřazení kouzlem se nemění.
- `monsterHealthVariancePercent`: životy monstra na začátku boje jsou náhodně v rozsahu min–max % hodnoty `health.value`.
- `strengthPerBonusDamage`: každých N bodů síly přidá 1 bod poškození.
- `damageVariancePercent`, `protectionVariancePercent`: zásah způsobí `náhoda(min–max % poškození) − náhoda(min–max % ochrany)`.
- `speedPerMove`, `maxMovesPerRound`: počet polí pohybu za kolo je `⌊rychlost / speedPerMove⌋`, nejméně 1 a nejvýš `maxMovesPerRound`.
- `blindAttackSkillPercent`: slepý útočník má jen toto procento bojové dovednosti.
- `hurryAttacksMultiplier`: násobek útoků pod kouzlem zrychlení.

Šance na zásah se rovná bojové dovednosti v procentech. Šance na kritický zásah se rovná dovednosti `criticalHit` a takový zásah zabíjí. Tyto vzorce a taktiky monster (`src/monster-ai.ts`) nemají vlastní nastavení.

## spells.json

`rules`:

- `partyDamagePercent`: kolik procent poškození mají útočná kouzla družiny a pasti, které položí, včetně kouzel z předmětů.
- `healingPercent`: násobek léčení kouzly v procentech, v boji i mimo něj.
- `magicTalentToStrength`: o kolik se zvýší síla kouzla za bod magického talentu při naučení a při každém seslání.
- `maxSpellStrength`: strop síly kouzla (10 000 = 100 %).
- `itemSpellStrength`: pevná síla kouzla seslaného z předmětu (`MAIN.EXE 0x5fe34` používá vždy 50).
- `lifeCostWhenOutOfMagic`: když chybí magické body, chybějící část se platí životy: `⌊chybí × max(⌊(100 − výdrž) · staminaPercent / 100⌋ + basePercent, 1) / 100⌋`.
- `temporaryEffectRounds`, `freezeRounds`: dočasné účinky (zrychlení, slepota, zuření, zmrazení) trvají `max(1, ⌊síla · kola / 100⌋)` kol.
- `berserk`: zuření stojí `lifeCostPercent` % aktuálních životů a zvýší sílu, bojové dovednosti a poškození na `strengthPercent` %.
- `drainPercent`: vysátí přenese až toto procento maxima životů nebo magie cíle.
- `panicMoraleLoss`: kouzla strachu sníží morálku monstra o `base + ⌊síla · strengthPercent / 100⌋`.
- `shieldHours`: ochranné kouzlo trvá `max(1, ⌊síla · shieldHours / 100⌋)` hodin.

`spells.<id>`: `name` a `school` slouží pro orientaci. `cost` je cena v magických bodech (maně), `level` minimální úroveň sesilatele. `combat` popisuje účinek v boji, `field` mimo boj:

- `damage`: poškození při plné síle. Skutečné poškození je `max(1, ⌊damage · síla / 100⌋)`, kde síla je síla kouzla po odečtení odolnosti cíle vůči magii.
- `heal`: léčení v procentech maxima životů při plné síle, `max(1, ⌊max · heal · síla · healingPercent / 1 000 000⌋)`.
- `cure`: stavy, které kouzlo vyléčí. `condition`: stav, který kouzlo způsobí.
- `trap`: past s poškozením `damage`. Při `lasting` past působí opakovaně. `area` je `one` (jedno pole) nebo `row` (celá řada).
- `drain` (`health` / `magic`), `shield` (`ally` / `self`), `banish` (`demon` / `any`).
- Příznaky `freeze`, `blind`, `sleep`, `panic`, `hurry`, `berserk`, `blink`, `flee`, `inspect`, `mega`, `disarm`, `light`, `map`, `recover`, `undefended` (kouzlo obchází odolnost) a `fullStrength` (odolnost rozhodne jen o tom, zda kouzlo zasáhne; zásah pak má plnou sílu).

Druh účinku musí zpracovávat kód. Nový příznak ani účinek u kouzla, které ho neumí, sám nic nezpůsobí. Čísla jde měnit volně.

## potions.json

Klíčem je číslo předmětu. `healthPercent` a `magicPercent` určují, kolik procent maxima životů nebo magie lektvar obnoví. `cure` je stav, který lektvar vyléčí. Lze měnit jen účinky, které lektvar v datech hry už má. Léčivý lektvar tak nemůže začít obnovovat magii.

## items.json

Klíčem je číslo předmětu. `name` a `type` slouží pro orientaci. Pole: `damage`, `protection`, `health` a `magic` (bonus k maximu), `attributeBonus` / `skillBonus` (`{ attribute|skill, value }`), `skillPenalties` (postihy dovedností, nejvýš dva), `spellStrength` (síla kouzla magického předmětu, u světla jeho intenzita), `charges` / `maxCharges` (náboje, u světla doba hoření v hodinách), `breakChance` (šance na rozbití při zásahu v promile), `weight` (gramy) a `price` (desetiny zlatého). Prokleté předměty bonusy odečítají.

## survival.json

- `camp.minHoursBetweenRests`: kolik hodin musí uplynout od posledního odpočinku.
- `camp.durationHours`: délka odpočinku, pokud se nespí až do rána.
- `camp.rationsPerMember`: dávky jídla na člena. Hladový člen se nezotaví.
- `camp.recoveryPercent`: kolik procent maxima životů a magie odpočinek obnoví. Hostince mají procento uložené přímo v datech mapy.
- `recoveryAttributeDivisor`: k obnově se přičte `⌊výdrž / N⌋` životů a `⌊magický talent / N⌋` magie. Platí i pro kouzlo zotavení.
- `tiredAfterHours`, `exhaustedAfterHours`: po kolika hodinách bez odpočinku přijde únava a vyčerpání.
- `exhaustion`: vyčerpaný člen ztrácí každé dvě hodiny `damagePercent` % aktuálních životů. Dokud si neodpočine, má `strengthPercent` % síly, `attributesPercent` % ostatních vlastností a `skillsPercent` % dovedností.
- `poisonDamagePerHour`: otrava ubere každou hodinu `max(min, náhoda 0…max)` životů, takže `min` padá častěji.
- `diseaseAttributeLoss`: o kolik trvale klesne náhodná vlastnost nemocného člena při každém odpočinku.
- `trapDamagePercent`: past na mapě způsobí náhodně min–max % svého poškození.

## economy.json

- `buyPriceDivisor`, `sellPriceDivisor`: nákup stojí `cena · sazba obchodníka / buyPriceDivisor` a výkup vynese `cena · sazba / sellPriceDivisor`. Při 120 je výkup přibližně 83 %.
- `healerConditionPricePercent`: cena vyléčení stavu u léčitele v procentech jeho základní ceny. Stav, který zde chybí, léčitel neléčí.
