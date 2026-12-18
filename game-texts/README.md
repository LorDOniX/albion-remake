# Texty hry

JSON v této složce obsahují texty hry. Hra je čte místo textů z datových souborů instalace přes `src/game-texts.ts`. Soubor se načte, až když je jeho text poprvé potřeba. Ve vývojovém serveru se úprava projeví po obnovení stránky.

| Soubor | Obsah | Původní data |
| --- | --- | --- |
| [system.json](system.json) | texty rozhraní a hlášky (číslo textu → text), včetně názvů kouzel (203–) | `ENGLISH/SYSTEXTS` |
| [words.json](words.json) | slova a témata rozhovorů (500–1499) | `ENGLISH/WORDLIS0.XLD` |
| [items.json](items.json) | názvy předmětů | `ITEMNAME.DAT` |
| [maps.json](maps.json) | texty map (číslo mapy → texty v pořadí) | `ENGLISH/MAPTEXT*.XLD` |
| [events.json](events.json) | rozhovory a texty událostí předmětů (číslo sady → texty v pořadí) | `ENGLISH/EVNTTXT*.XLD` |

Jména postav a monster jsou v datech postav (`game-settings`), ne tady.

**Vazba na instalaci:** každý soubor nese v `edition` otisk instalace, ze které vznikl (viz README v kořeni projektu, oddíl Podporovaná edice). S jinou instalací hra soubor nepoužije a čte její vlastní texty z XLD.

## Pravidla úprav

- **Pořadí textů** v `maps.json` a `events.json` se nesmí měnit: události odkazují na text jeho pořadím. Texty nepřidávejte ani nemažte, jen je přepisujte.
- **Kódy** `{LEAD}`, `{NAME}`, `{INK 001}` apod., zástupné znaky `%d`, `%u`, `%s` a `^` (zalomení řádku) je potřeba ponechat.
- **Znaky:** fonty hry kreslí jen ASCII a malá česká písmena `áéíóúůčďěňřšťžý` (a `ä`). Velká písmena s diakritikou fonty nemají. Původní data obsahují i pár nulových znaků a rozbitých znaků (německé zbytky na nepoužívané mapě 390), ty zůstávají beze změny.

## Obnovení původních textů

```sh
node tools/export-game-texts.mjs [cesta/k/XLDLIBS]
```

Skript znovu vytvoří všech pět souborů. Bez cesty čte `original-game-czech-language/XLDLIBS` a na konci vypíše znaky, které fonty nemají. Test `game-texts hold the texts of the original game files` ověřuje, že JSON odpovídá původním datům a obsahuje jen kreslitelné znaky. Pokud texty záměrně změníte, tento test selže a je potřeba ho upravit.
