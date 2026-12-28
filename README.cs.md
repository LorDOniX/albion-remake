# Albion

[English](README.md) | **Čeština**

Port hry Albion do prohlížeče v TypeScriptu a Three.js. Načítá mapy, texty a grafiku z české nebo anglické instalace, mezi kterými se dá přepínat (viz [Jazyk](#jazyk)).

[Chování hry](docs/ALBION-CHOVANI-HRY.md) je závazná specifikace pravidel. [Pokrytí kampaně](docs/ALBION-POKRYTI-KAMPANE.md) uvádí průchod po kapitolách a rozsah ověření.

## Data hry a autorská práva

Repozitář obsahuje kód portu, nástroje, dokumentaci a konfigurační/textové JSON soubory (`game-settings/`, `game-texts/`) pod licencí [MIT](LICENSE). Hra Albion a její originální binární data (grafika, mapy, hudba, videa, fonty) jsou majetkem jejich vlastníků (Blue Byte / Ubisoft) a nejsou součástí tohoto repozitáře. Ke spuštění je potřeba vlastní legální kopie hry (např. z GOG.com). Mimo git (v `.gitignore`) zůstávají:

| Složka | Obsah | Jak vznikne |
| --- | --- | --- |
| `original-game-czech-language/` | instalace hry (`XLDLIBS`, `DRIVERS`) | vlastní kopie hry |
| `game-en/` | anglická instalace hry (`XLDLIBS`, `DRIVERS`) | vlastní kopie anglické verze |
| `original-source-code/` | původní zdrojové kódy (jen pro studium / stavbu fontů) | [jhorneman/albion](https://github.com/jhorneman/albion) |
| `fonts/` | fonty hry pro prohlížeč (`albion-dos.ttf`, `albion-dos-mono.ttf`) | `python3 tools/build-inventory-font.py` (potřebuje `XLDLIBS/FONTS0.XLD` a `FONT.C` z původních zdrojů) |
| `music/` | volitelné nahrávky písní (`<číslo>.mp3`) | převod hudby z vlastní instalace (jinak běží vestavěná OPL2 FM syntéza) |
| `videos/` | volitelná videa (`intro.mp4`, `ending.mp4`) | `npm run convert-videos` (vyžaduje `ffmpeg` a `VIDEO/*.SMK` z vlastní instalace) |
| `hd/*` (kromě `hd/portraits/`) | HD balíček textur (`hd/portraits/` s 24 AI remasterovanými portréty je součástí repa) | [HD textury](#hd-textury) |
| `tests/fixtures/dos-saves/` | uložené pozice z DOS verze pro test importu | vlastní pozice z `SAVES/` |

Bez fontů použije hra náhradní písmo. Hudbu umí přehrát přímo vestavěný OPL2/AdLib FM syntezátor ze souborů `SONGS*.XLD` + `DRIVERS/ALBISND.OPL` (případně lze přidat vlastní MP3 do `music/`). Testy, které čtou data hry nebo DOS pozice, se bez nich přeskočí.

## Spuštění

Vyžaduje Node.js 20.19+ nebo 22.12+ a prohlížeč s WebGL 2 (2D i 3D mapy).

```sh
npm ci
npm run dev
```

Otevřete adresu vypsanou Vite, obvykle `http://127.0.0.1:5173/`. Vývojový server načte data hry automaticky ze složky `original-game-czech-language`. Anglickou verzi bere ze složky `game-en`. Jinou instalaci zvolíte proměnnou `ALBION_DATA=/cesta/k/albionu npm run dev`, anglickou proměnnou `ALBION_DATA_EN`. Bez vývojového serveru (např. na GitHub Pages nebo v produkčním sestavení z `npm run build`) se na úvodní obrazovce zobrazí zóna pro **přetažení složky hry nebo `.zip` archivu** (případně tlačítka **Vybrat složku hry** / **Vybrat .zip archiv**). Prohlížeč čte soubory lokálně a `XLDLIBS` + `DRIVERS/ALBISND.*` (asi 89 MB) si uloží do IndexedDB, takže při další návštěvě hra naběhne bez výběru. Uložená data lze smazat nebo nahradit v **Nastavení portu**, oddíl **Data hry**. Součástí repa je i workflow [`.github/workflows/pages.yml`](.github/workflows/pages.yml) pro automatické publikování na GitHub Pages (build do `dist/` automaticky přibalí i `hd/portraits/`).

Pomocné stránky ve složce `public/`: **/public/xld.html**, **/public/maps.html**, **/public/story.html**, **/public/monsters.html**, **/public/items.html**, **/public/spells.html** a **/public/jukebox.html** (OPL2 FM přehrávač s exportem do WAV) běží na stejném serveru. Jejich možnosti včetně parametrů testovacího spuštění popisuje [chování hry](docs/ALBION-CHOVANI-HRY.md#ulozeni).

Složky s volitelnou hudbou a videi umístěte při vývoji do kořene projektu a u produkčního sestavení vedle výsledného souboru `index.html`. Názvy souborů uvádí [oddíl o zvuku a scénách](docs/ALBION-CHOVANI-HRY.md#rozhrani).

Fonty ze složky `fonts/` přibalí `npm run build` do `dist/assets/`. Když při sestavení chybí, hledá je sestavení za běhu ve složce `fonts/` vedle `index.html`.

Produkční sestavení je statické. Obsah složky `dist/` (spolu s volitelnými složkami `music/`, `videos/` a `hd/`) stačí vystavit libovolným webovým serverem, např. `npx vite preview` nebo `python3 -m http.server`. Načíst ho přímo ze souboru (`file://`) nejde.

Data hry může produkční sestavení dostat i ze serveru, pak se složka nevybírá. Zkopírujte instalaci Albionu (celou, její `XLDLIBS` nebo jen soubory z `XLDLIBS`) do složky `game-data/` vedle `index.html` a vytvořte seznam souborů:

```sh
cp -r original-game-czech-language/XLDLIBS dist/game-data/
node tools/data-manifest.mjs dist/game-data
```

Anglická verze má vlastní složku `game-data-en/`:

```sh
cp -r game-en/XLDLIBS dist/game-data-en/
node tools/data-manifest.mjs dist/game-data-en
```

Hra i pomocné stránky pak načtou data z `game-data/manifest.json`, v angličtině z `game-data-en/manifest.json`. `npm run build` složku `dist/` vyprázdní, data je tedy potřeba nakopírovat až po sestavení. Data hry jsou chráněná autorským právem, takže takové nasazení patří výhradně na soukromý server (chráněný přístupem). Pokud si pro svůj server vytvoříte lokální `server.htaccess` (v `.gitignore`), `npm run build` ho automaticky zkopíruje jako `dist/.htaccess`.

## Jazyk

Hra se přepíná mezi češtinou a angličtinou tlačítkem **English** / **Čeština** na úvodní obrazovce nebo volbou **Jazyk** v **Nastavení portu**. Při první návštěvě se jazyk zvolí automaticky podle prohlížeče (`cs`/`sk` → čeština, ostatní → angličtina) a volba se pamatuje v `localStorage` (klíč `albion-language`). Jazyk zvolí i parametr `?lang=en` nebo `?lang=cs` v adrese. Přepnutí stránku znovu načte, protože se s jazykem mění celá instalace:

- **Data hry:** čeština čte `original-game-czech-language` (vývojový server `/__albion`, produkčně `game-data/`), angličtina `game-en` (`/__albion-en`, produkčně `game-data-en/`). Složka vybraná v prohlížeči se ukládá pro každý jazyk zvlášť (IndexedDB `albion-data` a `albion-data-en`). Příběh, rozhovory, předměty a systémové texty jsou tedy v jazyce instalace.
- **Texty portu:** vlastní texty portu (nabídky, nastavení, inventář, boj, hlášky i pomocné stránky `/public/*.html`) překládá `tr(česky, anglicky)` ze `src/lang.ts`, statické texty HTML atributy `data-en`.
- **Texty z `game-texts`** patří k české instalaci, anglická verze čte texty přímo ze svých XLD.
- **Uložené pozice** jsou společné: česká i anglická instalace patří do jedné rodiny (`EDITION_FAMILIES` v `src/saves.ts`), takže pozici uloženou v jednom jazyce lze nahrát ve druhém. Anglická data se od českých liší kromě textů jen v mapě 200 (jeden bajt) a 203 (několik bajtů událostí). Pozice uložená uprostřed události na mapě 203 proto nemusí v druhém jazyce přesně sedět.
- **Videa** (`videos/`) jsou pro obě verze stejná.

## Podporovaná edice

Port je ověřený na české instalaci Albionu ve složce `original-game-czech-language`. Anglická verze (7/29/1996, `game-en`) se načítá přes [přepínač jazyka](#jazyk). České texty leží v souborech pro angličtinu (`XLDLIBS/ENGLISH`) a písmena s diakritikou jsou přímo ve fontech hry. Hra potřebuje celou složku `XLDLIBS` (vybrat lze kořen instalace nebo přímo `XLDLIBS`). Videa ze složky `VIDEO` se do MP4 převádějí zvlášť.

Jiné jazykové verze nebo vydání se nejspíš načtou taky, protože formáty archivů jsou stejné. Rozložení textů, data kampaně a nastavení v `game-settings` ale odpovídají české instalaci a na jiných verzích ověřené nejsou.

Uložené hry patří ke konkrétní instalaci. Hra ji pozná podle otisku SHA-256 souborů `MAPDATA1–3.XLD`, `ITEMLIST.DAT`, `ITEMNAME.DAT`, `ENGLISH/MAPTEXT1.XLD` a `INITIAL/CHESTDT1.XLD`. Pro ověřenou českou instalaci je to `07fb120e…62ecb1`, pro anglickou `3543e546…cc029a`. Pozice uložené s jinými daty jsou v seznamu zablokované s poznámkou „jiná instalace nebo verze“. Import DOS pozic (`SAVES/SAVE.0xx`) podporuje formát verze 1.38.

## Známé rozdíly proti DOS verzi

Pravidla hry vycházejí z původních zdrojů (`original-game-czech-language/src`, `original-source-code`). Kde se zdroje od vydané hry liší, platí vydaná hra. Úmyslné a známé rozdíly:

- **Obraz:** Hra se vykresluje přes WebGL v rozlišení okna prohlížeče.
  - V původním vzhledu 3D stínuje přes stínovací tabulky palety a průhledné stěny počítá přesně jako DOS. Perspektiva, vyhlazení a přechody scén jsou ale aproximace.
  - HD vzhled (balíček `hd/`, jinak zvětšení 2xBR za běhu) míchá barvy plynule místo výběru nejbližší barvy palety.
- **Rozhraní:** Okno voleb v rozhovoru má pevný horní okraj na řádku 88. Originál ho stavěl na horní hranu panelu, takže při změně počtu voleb poskakovalo.
- **Ukládání:**
  - Pozice se ukládají do IndexedDB prohlížeče (včetně rychlého uložení `F6` / načtení `F7`, automatického ukládání a zálohy do JSON), ne přímo do `SAVES/`.
  - Nová pozice má předvyplněný název podle kapitoly a dne. Okno **Obnovit hru** ukazuje na druhém řádku úsek kampaně.
  - Podporován je obousměrný přenos s DOS verzí 1.38 (import i export `SAVE.0xx`).
- **Hudba a videa:** hudbu přehrává vestavěný OPL2/AdLib FM syntezátor přímo z `SONGS*.XLD` (s volitelnými MP3 v `music/`). Videa (`videos/*.mp4`) jsou volitelná a lze je převést z vlastních `VIDEO/*.SMK` skriptem `npm run convert-videos`.
- **Testovací relace** (`?map=…`, referenční mapy v režimu ladění) dávají každému členovi družiny aspoň 100 zl. Běžná nová hra začíná jako v DOSu.
- **Neobsluhované nebo neověřené:**
  - Nastupování na dopravní prostředek ovládaný hráčem.
  - Část vizuálních sekvencí kouzel, které používají obecné bojové efekty.
  - Vyvážení při běžném hraní a alternativní větve kampaně (průchod v testech používá u vybraných bojů zesílenou družinu).

  Podrobnosti jsou v tabulce [Známé meze](docs/ALBION-CHOVANI-HRY.md#meze) a v [pokrytí kampaně](docs/ALBION-POKRYTI-KAMPANE.md).

## Nastavení hry

Číselná pravidla a herní data jsou ve složce [game-settings](game-settings/README.md). Patří k nim úrovně, statistiky postav a monster, kouzla, lektvary, předměty, boj, odpočinek, ceny a profily obtížnosti. JSON obsahuje aktuální hodnoty původní hry a hra je čte místo konstant v kódu a hodnot z datových souborů.

## Texty hry

Texty rozhraní, slova rozhovorů, názvy předmětů, texty map a rozhovory jsou ve složce [game-texts](game-texts/README.md). Hra je čte místo textů z instalace, pokud byly vytvořené ze stejné instalace. Původní stav obnoví `node tools/export-game-texts.mjs`.

## HD textury

HD balíček se vytváří z vlastní instalace hry a do repozitáře nepatří (složka `hd/` je v `.gitignore`):

```sh
node tools/export-hd.mjs [--scale 2|3|4] [--format webp|png] [--quality 1-100] [--nearest skupiny|none] [cesta/k/XLDLIBS]
```

Nástroj zvětší algoritmem xBR tyto části grafiky:
- 3D podlahy, stěny, objekty (včetně NPC) a panorama oblohy,
- 2D dlaždice: každá se zvětšuje se sousedy, kteří vedle ní na všech mapách leží nejčastěji (zvlášť pro každou z osmi stran), aby navazovala na okolí. AI vidí okolí tak, jak ho vidí hráč: spodní dlaždice s překryvy nad nimi a pod překryvnou dlaždicí spodní dlaždici, na které nejčastěji leží. Obě vrstvy pak mají stejné stínování. Na mapě pak hra v pásu 2,5 původního pixelu u každé hrany srovná barvy se sousední dlaždicí, takže ani AI zvětšení nevytváří síť švů. Ostré hrany nakreslené v originále zůstanou,
- postavy družiny a NPC,
- portréty, ikony předmětů, postavy v inventáři a kamenné pozadí oken.
- celoobrazovkové obrázky (hlavní menu, tábor, truhly, dveře, obrázky ve skriptech),
- boj: monstra, grafika kouzel, taktické ikony a bojová pozadí. Bojiště se v HD kreslí ve čtyřnásobném rozlišení.

Výjimkou jsou postavy družiny, NPC a monstra (skupiny `figures` a `monsters`). Zůstávají pixelové: barvy se zvětší nejbližším pixelem a xBR vyhladí jen obrys. Jejich tváře mají jen pár pixelů a xBR i AI je rozmazávaly. Jiné skupiny nastaví `--nearest figures,monsters,…` a `--nearest none` vrátí xBR nebo AI pro všechny.

Výsledek uloží do stránek WebP nebo PNG (po labyrintech, po 2D tilesetech a postavy zvlášť) a do souboru `hd/pack.json`, kde je u každého obrázku poloha a velikost snímků. Při 4× zvětšení trvá export asi minutu a půl. Stránky jsou ve výchozím stavu WebP: barvy ztrátově (`--quality`, výchozí 90, 100 = bezztrátově) a kanál průhlednosti bezztrátově, jen u stránek, kde nějaký snímek průhlednost má. Kolem každého snímku je na WebP stránce okraj 8 px z jeho krajních pixelů, aby ztrátová komprese nemíchala barvy sousedních snímků do okrajů. WebP potřebuje balíček `sharp` (`npm install -D sharp`). Bez něj, nebo s `--format png`, vzniknou PNG stránky (zhruba 380 MB). Stránky mají v názvu označení sestavení, takže hra spuštěná se starším `pack.json` nenačte stránky z nového exportu (obrázky pak zůstanou původní, dokud stránku neobnovíte). V HD režimu se velký portrét v inventáři zobrazí jako HD obrázek místo původního stínovaného zvětšení.

Animace FLIC a filmové scény se v HD zvětšují za běhu na grafické kartě shaderem 2xBR (dvakrát, tedy 4×). Do balíčku se nevejdou, protože by šlo o gigabajty snímků. Stejně se za běhu zvětšuje drobná grafika rozhraní, kterou hra nemá v archivech, ale v kódu (`GRAPHICS.C`): kurzory, symboly zranění, léčení a nemoci na portrétech v HUD, symboly v rozích 3D okna, symbol myši u textových oken a kompas, oko a hodiny speciálních předmětů. Průhlednost se zvětšuje zvlášť jako maska, takže i okraje jsou vyhlazené.

HD režim zapne parametr `?hd=1` nebo volba **HD textury** v nastavení portu. Přepnout jde i za běhu. 2D mapy se v HD vykreslují v plném rozlišení obrazovky. Hra HD obrázky přebarvuje podle aktuální palety podle původních pixelů, takže den a noc, tmavé mapy i cyklování barev fungují jako v originálu.

U produkčního sestavení patří složka `hd/` vedle `index.html`.

### Zvětšení umělou inteligencí

Místo xBR lze použít AI zvětšovač. Postup [AlbionHiRes](https://github.com/IS4Code/AlbionHiRes) (ESRGAN s modelem `deviantPixelHD_250000.pth`, odšumění waifu2x a vrácení barev originálu) dělá skript `tools/ai/albion_hires.py`:

```sh
bash tools/ai/setup.sh            # jednou: .venv-ai (PyTorch s CUDA, spandrel), nunif (waifu2x) v .ai-tools, sharp
node tools/export-hd.mjs --ai-input
.venv-ai/bin/python tools/ai/albion_hires.py --import
```

Skript postupně:
1. **ESRGAN:** zvětší `hd-ai/input` modelem z kořene repozitáře, výchozí je `deviantPixelHD_250000.pth`. Jiný model se zadá přes `--model`, spandrel načte i další modely z OpenModelDB. Na grafické kartě běží v FP16, velké obrázky zpracovává po částech (`--tile`).
2. **waifu2x:** odšumí výsledek. Použije nunif (PyTorch verzi waifu2x), CUnet art a úroveň šumu 1 jako waifu2x-caffe. Úroveň se mění přes `--noise-level`, odšumění se vypne přes `--denoise none`.
3. **Barvy:** výsledku ponechá jas a barvu vezme z originálu zvětšeného na stejnou velikost. Tím vrátí barvy, které ESRGAN posune. AlbionHiRes to dělá v ImageMagick, `--no-colorize` krok vypne.
4. **Uložení:** zapíše `hd-ai/output` a s `--import` rovnou spustí `tools/import-hd.mjs`.

Další volby:
- **`--groups`:** zpracuje jen vybrané skupiny, například `--groups pictures,monsters,map2d`.
- **`--masks`:** zvětší modelem i masky průhlednosti. Bez této volby použije import xBR.
- **Pokračování:** hotové snímky z `hd-ai/output` se přeskakují, takže přerušený běh pokračuje tam, kde skončil. Znovu je zpracuje `--force`.
- **Opakovaný export:** `export-hd.mjs --ai-input` nemaže `output`.

Licence modelu deviantPixelHD dovoluje jen nekomerční použití. Model je v `.gitignore`.

Jiný nástroj (Real-ESRGAN, chaiNNer…) jde použít ručně:

```sh
node tools/export-hd.mjs --ai-input [složka, výchozí hd-ai] [cesta/k/XLDLIBS]
# AI zvětší hd-ai/input → hd-ai/output (stejná jména souborů, PNG, u všech stejný celý násobek)
# volitelně i masky: hd-ai/input-masks → hd-ai/output-masks
node tools/import-hd.mjs [--format webp|png] [--quality 1-100] [--nearest skupiny|none] [složka]
```

Co obsahuje vstup pro AI:
- **`hd-ai/input/`:** každý snímek v původním rozlišení jako samostatné PNG bez průhlednosti. Jméno začíná skupinou (`map2d3-…`, `pictures-…`, `monsters-…`), takže jde snadno zvětšit jen část.
- **Kontext:** 2D dlaždice mají kolem sebe sousedy z mapy, obloha a opakující se 3D podlahy a stěny mají přesah z opačné strany.
- **Průhledná místa** jsou vyplněná barvou nejbližšího viditelného pixelu, aby AI kolem tvarů nevytvořila tmavý lem.
- **Masky:** průhlednost je zvlášť jako maska v `hd-ai/input-masks/`.
- **`manifest.json`** říká, kde v souboru leží vlastní obrázek.

Co udělá import:
- **Oříznutí:** z výstupu AI vyřízne vlastní obrázky bez kontextu.
- **Průhlednost:** vezme ji ze zvětšené masky. Když chybí, použije původní masku zvětšenou xBR.
- **Chybějící snímky** doplní přes xBR, takže AI může zvětšit jen vybrané skupiny.
- **Pixelové skupiny** (`--nearest`, výchozí `figures,monsters`) výstup AI vynechá a zvětší nejbližším pixelem s obrysem z xBR. AI je tedy nemusí zpracovávat (`albion_hires.py --groups` bez nich).
- **Výsledek:** zapíše nový `hd/`. Hra AI výstup přebarvuje podle palety stejně jako xBR, takže by AI měla zachovat barvy originálu.

## Průchod

Po úvodním monologu v kajutě na Torontu můžete prozkoumat vybavení kajuty a vyjít na chodbu. Od startu jděte o jedno pole na východ, čtyři na sever a sedm na východ k automatickým dveřím. Pak pokračujte na sever.

Po odchodu z kajuty najděte **Joea Bernarda** ve východní dílně Toronta. Pohybuje se přibližně mezi souřadnicemi (195, 35) a (213, 38). Zeptejte se na bezpečnostní složky. Joe vám může prozradit kód ke vstupu na servisní palubu. Její první klávesnice je na severní stěně u (212, 5): stoupněte si na (212, 7), otočte se na sever a použijte **R**. V podpalubí otevírají některé dveře roboti přejíždějící přes nášlapné spínače. Za servisní palubou můžete prozkoumat místnost COM a vrátit se k Joeovi s výsledkem.

### Referenční mapy (režim ladění)

Na mapě **144 · Dveře a spínače** začínáte přímo před zavřenými dveřmi. Stiskněte **F** pro popis, **R** pro otevření a **W** pro průchod. Druhou mříž na (36, 6) ovládají tři spínače na (32, 6), (33, 6) a (34, 6). Použijte je ze sousedních polí z jihu. Trvalé změny dveří a stav spínačů se zachovají při přepínání map do nového importu nebo obnovení stránky.

V nabídce **Mapa** vyberte **157 · Herní průchod**, klikněte do 3D pohledu a stiskněte **W**. První krok na dlaždici (8, 18) zobrazí původní českou zprávu. Východ na (4, 4) vede do mapy 156 na (41, 35). O krok zpět na (41, 36) je návrat do mapy 157.

Na mapě **146 · Truhla s klíčem** použijte **R** a vezměte obsah. Přepněte na **145 · Zámek**, stiskněte **R**, zvolte **Otevřít zámek** a vyberte **klíč ke dveřím**. Klíč zůstane v batohu.

Pro ověření přechodu mezi režimy vyberte **310 · Vězení Kenget** a jděte tři pole na sever. Vstoupíte do 3D podzemí na mapě 154. Pro návrat couvněte klávesou **S**.

## Odlet z Toronta a cesta do Jirinaaru

Na Torontu můžete přes pravé tlačítko a **Čekat** posunout herní čas. Od začátku hry po 12 hodinách zazní první výzva, po 14 hodinách přijde druhá s volbou **Ano, nahlásit.** nebo **Ne, ještě počkat.** Pokud zůstanete na lodi, výzva se po dalších dvou hodinách vrátí. Po potvrzení odletu pokračujte jednotlivými scénami, až dostanete zpět řízení na mapě 111. Tom už bude mít v družině Rainera.

Na mapě 111 otevřete klávesou **R** dveře na (66, 42) z pole (66, 41). V chodbě potkáte Giriu. Projděte na (33, 40), kde začne audience u Sebai-li Wrinn. Pokud přijmete úkol, po dočtení rozhovoru dostanete klíč k východu na (74, 65). Při odmítnutí vás vyvedou do Jirinaaru jiným vchodem. [Přehled pokrytí kampaně](docs/ALBION-POKRYTI-KAMPANE.md) uvádí další kroky a varianty průchodu.

## Družina v Belovenu

1. V režimu ladění vyberte **261 · Beloveno: Siobhan**. Z výchozího bodu (7, 16) jděte na východ k (21, 16) a pak na jih k (21, 20). Stiskněte **T** směrem na jih a přijměte Siobhan. Na portrétu dvojklikem otevřete inventář nebo z kontextové nabídky zvolte Siobhan za vůdce.
2. Dveře na (10, 5) otevřete klávesou **R** z východu. Schody u (4, 10) vedou do sklepa (262). Za dveřmi na (20, 7) je truhla s penězi na (30, 12); pro otevření se postavte na (31, 12) a otočte se na západ. Vraťte se po schodech a vyjděte z domu do města (283).
3. V ulicích města můžete přes pravé tlačítko a **Čekat** posunout čas. Po 8:00 je otevřený Baggův obchod, vchod je na (11, 41). Uvnitř se postavte na (31, 9), otočte se na sever a použijte **T** přes pult. Nabídka **Co máte?** otevře obchod. Koupenou výbavu nasadíte v inventáři.
4. Z obchodu se vrátíte do ulice přes pole (32, 16). Vchod do hostince je na (45, 28). Promluvte s hostinským na (8, 32) a zaplaťte za nocleh.

## Ukázky taktického boje

- Po čerstvém importu vyberte **200 · Divočina: Skrinni**. Tom začne s Drirrem a Sirou na (86, 153). Jeden krok na sever spustí střetnutí se dvěma Skrinny.
- Pro příběhový souboj vyberte **122 · Stará budova Tvůrců: Argim**. Na výchozím místě (81, 11) nechte Toma jako vůdce, použijte **R** směrem na západ a potvrďte útok na stavbu. Vítězství otevře původní pokračování na mapě 164. Výběr mapy zachová již rozehranou družinu.

[Pravidla taktického boje](docs/ALBION-CHOVANI-HRY.md#boj) popisují příkazy, cílení, průběh kola a kořist.

[Technická analýza formátů a původního enginu](docs/ALBION-PORT-ANALYZA.md)

## Zdroje, repozitáře a poděkování

Port čerpá z následujících původních podkladů, komunitních repozitářů, algoritmů a nástrojů:

### Původní hra a referenční repozitáře
- **Blue Byte Software / Ubisoft — Albion (1995)** ([GOG.com](https://www.gog.com/en/game/albion)) — původní MS-DOS hra, binární data (`XLDLIBS`, `DRIVERS`, `VIDEO`, `MAIN.EXE` v1.38) a česká i anglická edice.
- **[jhorneman/albion](https://github.com/jhorneman/albion)** — historické snapshoty C zdrojových kódů (`051195`, `121095`, `221195`) a `3DM.LIB` zveřejněné Juriem Hornemanem; hlavní reference pro herní pravidla, 2D/3D pohyb, události, rozhovory, boj a šířky znaků z `FONT.C`.
- **[csinkers/ualbion](https://github.com/csinkers/ualbion)** — open-source C# reimplementace Albionu; reference pro binární formáty (`XLD`, `MAPDATA`, `LABDATA`, `PALETTE`, sprity, textové tabulky), mapování assetů (`alb_assets.json`) a profily verzí.
- **[Dobový průvodce Albionem (GameFAQs)](https://gamefaqs.gamespot.com/pc/196575-albion/faqs/1697)** — orientační průchod kapitolami použitý při sestavování [pokrytí kampaně](docs/ALBION-POKRYTI-KAMPANE.md).

### HD zvětšování, pixel-art a AI pipeline
- **[IS4Code/AlbionHiRes](https://github.com/IS4Code/AlbionHiRes)** — postup a inspirace pro kontextové zvětšování 2D dlaždic, ESRGAN (`deviantPixelHD_250000.pth`) + odšumění waifu2x a vrácení původních barev (`tools/ai/albion_hires.py`).
- **[nagadomi/nunif](https://github.com/nagadomi/nunif)** — PyTorch implementace **waifu2x** (`CUnet art`) pro odšumění po ESRGAN v `tools/ai/setup.sh` a `tools/ai/albion_hires.py`.
- **[chaiNNer-org/spandrel](https://github.com/chaiNNer-org/spandrel)** a **[OpenModelDB](https://openmodeldb.info/)** (výchozí ESRGAN model `deviantPixelHD_250000.pth`, nekomerční licence) — načítání PyTorch super-resolution modelů v `tools/ai/albion_hires.py`.
- **Hyllianův xBR / 2xBR** a **[joseprio/xBRjs](https://github.com/joseprio/xBRjs)** (`xbr-js`) — offline generování HD balíčku (`tools/export-hd.mjs`) a real-time WebGL 2 shader 2xBR (`src/upscale-gl.ts`).
- **Google Gemini Image API (`gemini-2.5-flash-image`)** — volitelný skript pro remaster portrétů (`tools/ai/remaster-portraits.mjs`), použitý pro 24 přibalených AI portrétů v `hd/portraits/`.

### Zvuk, video a vývojové nástroje
- **Miles Sound System (AIL) XMI a Yamaha OPL2 (YM3812) / AdLib FM** — specifikace formátů a čipu použité pro vestavěný XMI sekvencer, načítání nástrojů `ALBISND.OPL`, samplů `WAVELIB0.XLD` a OPL2 FM syntezátor (`src/xmi-player.ts`, `src/audio.ts`).
- **[Three.js](https://threejs.org/)** (`three`) — WebGL 2 renderer pro 3D mapy (`src/scene.ts`).
- **[Vite](https://vite.dev/)** a **[TypeScript](https://www.typescriptlang.org/)** — sestavení a typová kontrola.
- **[sharp](https://sharp.pixelplumbing.com/)** a **[lukeapage/pngjs](https://github.com/lukeapage/pngjs)** — tvorba WebP/PNG atlasů HD textur (`tools/export-hd.mjs`, `tools/import-hd.mjs`).
- **[FFmpeg](https://ffmpeg.org/)** — volitelný převod Smacker videí (`VIDEO/*.SMK`) do MP4 (`tools/convert-videos.mjs`).
- **[DOSBox](https://www.dosbox.com/)** — srovnávací ověřování a zachytávání snímků oproti původnímu DOS `MAIN.EXE` (`tools/dosbox/`).
