# Plán implementace Albionu

Cílem je samostatný port Albionu v TypeScriptu a Three.js, který načte místní českou instalaci a umožní hrát od **Nové hry** až po závěr. Za hotovou hru budu považovat verzi, ve které lze projít hlavní příběh i vedlejší úkoly české edice, používat běžné herní systémy a po zavření prohlížeče obnovit rozehranou pozici.

Referenční chování budeme ověřovat proti stejné české instalaci spuštěné v DOSu. Pro výklad souborů a pravidel máme [technickou analýzu](ALBION-PORT-ANALYZA.md), dobové zdroje a UAlbion. Při rozporu má přednost to, co lze reprodukovat na českých datech a v běžící hře.

## Hotový základ

| Fáze | Stav v projektu |
| --- | --- |
| 1. Čtení dat a 3D mapy | Místní import archivů XLD, palety, `LABDATA`, 3D geometrie, sprity statických objektů, základní kolize a půdorys. |
| 2. Hratelný průchod | Událost spuštěná pohybem, český mapový text, jednorázový příznak a obousměrný přechod 157 ↔ 156 se souřadnicemi z dat. |
| 3. Dveře a spínače | Použití, větvení podle příznaků a změny dlaždic. Otevřené dveře mění obraz i kolizi a jejich stav vydrží při přepínání map. |
| 4. Zvuky | Původní jednorázové efekty dveří a spínačů z `SAMPLES*.XLD`, hlasitost podle události a přepínač zvuku v rozhraní. |

V prohlížeči je teď čtrnáct referenčních map. Hráč může začít na Torontu z nabídky nové hry, přepínat referenční lokace a ukládat do dvou slotů. [Ovládání prototypu](../README.md)

## Fáze 5 · Stav hry, ukládání a první zámek

**Postup.** Zavést jeden model rozehrané hry pro polohu, příznaky, změny map, stav družiny a předměty. Události a hráčovy akce mění tento model, 3D scéna z něj čte. Přidat verzovaný webový formát uložené hry v IndexedDB, včetně identifikace datové edice. Na jedné původní lokaci ověřit celý řetězec sebrání klíče, použití správného předmětu a otevření zámku. Způsob spotřeby klíče a chování při chybějícím klíči převzít z ověřené DOS trasy.

**Hotovo, když** hráč může uložit před sebráním klíče i po otevření dveří, zavřít stránku a obnovit odpovídající stav. Na starých mapách dál fungují jednorázové události a přechody. Poškozené či nekompatibilní uložení lze odmítnout bez přepsání existující pozice.

**Ověřeno v prohlížeči.** Truhla 194 na mapě 146 dává klíč 85 pro zámek 103 na mapě 145. Průchod používá výběr referenčních map. Oba stavy lze obnovit po zavření karty. Chování klíče vychází z originálních dat a kódu zámku.

## Fáze 6 · 2D mapy a start nové hry

**Postup.** Doplnit 2D vrstvy, sady dlaždic, animace a sprity družiny. Sdílet s 3D mapami stav, události a přechody, včetně uložení cílové polohy a směru. Z originálu zjistit startovní mapu, polohu, družinu, obsah inventáře a příznaky. Přidat základní nabídku **Nová hra / Pokračovat** a zprovoznit úvodní herní úsek. Úvodní animace a zvuk se dokončí ve fázi 11.

**Hotovo, když** z čistého profilu vznikne správný počáteční stav a první ověřený úsek lze projít z nabídky hry. Funguje přechod 2D ↔ 3D a načtení uložené pozice v obou režimech.

**Ověřeno.** Nová hra začíná na mapě 300 na (31, 76) směrem na východ, v 8:00, s Tomem, pracovním oděvem, botami, pěti dávkami jídla a prázdným batohem. Start vychází z `Init_party_data` a výbava z českého archivu `INITIAL/PRTCHAR0.XLD`. V prohlížeči prošel úvodní monolog, prozkoumání konzole a odchod z kajuty na chodbu. Obnovení 2D pozice zachovalo otevřené dveře; z obnovené 3D pozice šlo projít zpět přes původní přechod 310 ↔ 154. Čtení dlaždic a tabulek událostí prošlo na všech 117 neprázdných 2D mapách české instalace. Na úvodní trasu navážou NPC a rozhovory ve fázi 7.

## Fáze 7 · NPC, dialogy a první úkol

**Postup.** Načíst postavy, jejich sprity, pohyb a sady událostí. Rozšířit spouštěče o rozhovor, použití předmětu a podmínky nad stavem úkolů. Načíst české dialogové a systémové texty, portréty, slovník a příkazy pro formátování. Ověřit diakritiku podle českých fontů a textů. Začít konkrétním úkolem s více větvemi a se změnou světa.

**Hotovo, když** lze s postavou promluvit, vybrat různé odpovědi, získat úkol nebo předmět, splnit podmínku a vrátit se pro výsledek. Po uložení a načtení se dialog řídí dosaženým stavem.

**Ověřeno.** První úkol používá Joeovu původní sadu událostí 184 a mapy Toronto (300) a servisní paluba (150). Test nad českými daty prošel z kajuty k Joeovi, přes klávesnici, spínače a dveře ovládané roboty až k pistoli v COM místnosti a zpět k Joeovi po prohledání hlídkou. V prohlížeči prošly volby rozhovoru, obnovení větve po uložení, chybný i správný kód a sestup do 3D. Načítají se původní portréty, systémové texty a témata ze slovníku. Pokrytí dalších dialogových akcí a chování postav se bude rozšiřovat podle dalších úseků.

## Fáze 8 · Družina, inventář a hospodaření

**Postup.** Doplnit atributy, zdraví, stavy a dovednosti postav, správu družiny, vybavení, truhly, obchod, peníze, herní čas a odpočinek. Pravidla ověřovat společně s daty předmětů a s konkrétními změnami vlastností, které pozorujeme v DOSu. Hráčovo rozhraní navázat na společný model z fáze 5.

**Hotovo, když** jeden ucelený průchod pokryje přijetí člena družiny, kořist, výměnu výbavy, obchod a odpočinek. Předměty, atributy a čas se po uložení obnoví a události nad nimi vyhodnotí stejnou větev jako před uložením.

**Ověřeno.** Referenční trasa vede z domu Siobhan (261) přes sklep (262) do Belovena (283), k Baggovi (268) a do hostince (260). Používá původní náborový dialog, truhlu s penězi, otevírací dobu obchodů, skutečné skladové zásoby a skript hostinského. Automatický test ověřuje odmítnutí i přijetí Siobhan, jednorázovou kořist, cenu nákupu, změnu ochrany po výměně přilby a obnovení zdraví po noclehu. V prohlížeči prošel nábor a na kontrolních pozicích také nákup, výměna výbavy, uložení a obnovení vybavení a skladu i zaplacení noclehu. Batoh je v prototypu společný; boj a účinky kouzel jsou součástí následující fáze.

## Fáze 9 · Taktický boj a magie

**Postup.** Implementovat střetnutí, rozestavení na původní mřížce 6 × 5, pořadí tahů, pohyb, útoky a AI. Pak doplnit kouzla, dosah a cílení, stavové efekty, útěk, porážku, zkušenosti a kořist. Oddělit pravidla boje od jeho animací. Pro testy použít řízené náhodné hodnoty a vedle nich porovnávat rozsahy výsledků s DOS verzí.

**Hotovo, když** původní událost spustí běžný boj i boj s kouzly, hráč může vyhrát, ustoupit nebo prohrát a výsledek se správně promítne do družiny, mapy a příběhu.

**Ověřeno.** Mapa 200 spustí střetnutí s původní skupinou Skrinnů 100. Událost ve staré budově Tvůrců u Jirinaaru (122) spustí boj s Argimem ze skupiny 181. Vítězství nastaví příběhový příznak a přepne mapu na 164; ústup a porážka tuto větev neotevřou. Testy používají české archivy a řízenou náhodu pro ověření výpočtu poškození, kouzel, munice, zkušeností i kořisti. V prohlížeči prošlo střetnutí se Skrinny se Zmrzlou štěpinou, ústup od Argima i vítězný přechod na mapu 164 a jeho obnovení z uložené pozice. Zbývající zvláštní kouzla a taktiky budou přibývat s pokrytím příběhu; originální bojové animace nejsou součástí této verze.

## Fáze 10 · Celý příběh a pokrytí obsahu

**Postup.** Rozdělit kampaň na úseky mezi přirozenými kontrolními body. V každém úseku zmapovat návazné lokace, NPC, předměty a události. Doplnit typy příkazů, na kterých daný úsek závisí. V diagnostice uvádět mapu a ID neobsloužené události nebo chybějícího prostředku, aby šlo odlišit datovou chybu od herní podmínky. Vedle hlavní cesty ověřit odbočky, návraty do starších lokací a alternativní řešení úkolů.

**Hotovo, když** lze hlavní příběh projít až k závěrečné herní události z nové hry, se skutečným ukládáním a bez zásahů do stavu. Pro každou oblast existuje ověřený průchod k dostupným vedlejším úkolům a výsledek je zaznamenaný v přehledu pokrytí.

**Rozpracováno.** Od Nové hry navazuje původní výzva k odletu, havárie, probuzení u Iskai, audience, obě cesty do Jirinaaru, slavnost, celé vyšetření vraždy, kapitola na Gratogelu s dolem Drinno, plavba s Garrisem do Belovena a na Maini nábor Khunaga, ohlášení u Herrase a Kontosova kobka v Kounosu, Srimalinar, záchrana Herrase, odhalení Kontose u svatyně, odjezd s Frillem do Dji Cantos na Umaju Konny, Ohl a cesta přes kamenitý pás zajetí Torontem s Joeovou záchranou, servisní podlaží a Joeova sabotáž u konzole reaktoru s návratem k radě v Dji Cantos a cesta do Khamulonu Kenget Kamulose přes tajnou chodbu a vězení a první tři patra jeho sklepení. Testy s českými archivy hrají tento úsek bez zásahů do stavu: Argima řeší Drirrovým rozhovorem, s Bradirem svádí skutečný souboj, v dolech poctivě počítají pasti a zámky a peníze na plavbu získají prodejem nalezených cenností. Povinné souboje na Maini test vyhrává „maximálním útokem“ a ověřuje jejich následky; družina je proti tamním nestvůrám výrazně slabší (Rinrii srazí člena jedním zásahem) a srovnání životů a poškození s originálem je otevřený úkol fáze 15. Další úsek je čtvrté patro sklepení Khamulonu (mapa 157). Ověřené trasy a známé mezery jsou v [přehledu pokrytí kampaně](ALBION-POKRYTI-KAMPANE.md).

## Fáze 11 · Obraz, hudba a vydání

**Postup.** Zprovoznit úvodní a závěrečné sekvence, hudbu a prostorové zvuky z původních dat. Porovnat reprezentativní scény s DOS verzí a doladit perspektivu, průhlednost, animace, stínování a cyklování palet. Průběžně měřit načítání a plynulost. Dokončit české nabídky, nastavení, chybové stavy a návod k místnímu importu. Sestavení obsahuje kód portu a k hraní načítá data vybrané instalace.

**Hotovo, když** z produkčního sestavení projde nová hra, uložení, obnovení a dokončení kampaně. Ověříme načtení dat, ovládání, obraz i zvuk v prohlížečích zvolených pro vydání. Podporovanou českou edici a známé rozdíly proti DOS verzi uvedeme v návodu.

**Rozpracováno.**

- **Závěr kampaně.** Scénáře 59 a 61 přehrávají původní klipy 14–19 z `ENGLISH/FLICS0.XLD` včetně dílčích sekvencí a pauz mezi českými texty. Dekodér podporuje paletové, úplné a rozdílové snímky. Přechody do černé a bílé jdou podle `COLOURS.C` v 10 krocích po 10 %, tři snímky při 70 Hz na krok (ztmavení 0,43 s, rozsvícení 0,47 s), což sedí se záznamem vydané hry (`grafika/konec.mp4`: 0,40–0,47 s).
- **Hudba.** Hlavička mapy nese logické číslo hudby a tabulky z `MAP.C` `Set_music` z něj vyberou hudební a ambientní skladbu, které hrají současně ve smyčce. Souboj hraje skladbu 26, porážka 43, hlavní nabídka je tichá. Skladby se přehrávají z nahrávek `music/<číslo>.mp3`; jejich délky odpovídají skladbám `SONGS0.XLD` (ověřeno výpočtem z XMI). Syntéza přímo z XMI zatím není.
- **Světlo a tma** (`lighting.ts` podle `MAP.C`, `2D_MAP.C` a `3D_MAP.C`). Trvale tmavé mapy svítí kouzlem Světlo nebo nesenými světly, s Iskaiem ve vedení o 25 % víc; ve 2D se tmavnou barvy 1–191, ve 3D se zkracuje dohled podle „shade factoru“ (mění se nejvýš o 20 za snímek). Venkovní mapy prolínají podle hodiny černou, noční a denní paletu (`Second_map_palette_nrs`), ve 3D s mlhou do cílové barvy labyrintu. Ztmavení se vzdáleností počítá přesně jako engine (`shadeLevel`): stupeň `ShadeFunction[(Shade_factor × hloubka) >> 11]` z `Function_A` a `Function_B` labyrintu, u stěn posun strany podle `Shade_offsets` × `Shade_deviation`; stupeň/64 k cílové barvě, 63 je tma. Obloha podle 3DM `DrawBackgroundPicture`: panorama `3DBCKGR` 1:1 v řádcích okna od horizontu výš o `Background_offset`, vodorovně podle úhlu sloupce s `Background_angle_factor` opakováními za otočku, nad ním `Sky_colour` a pod ním `Floor_colour` (v kobkách černá); `Horizon_Y` labyrintu posouvá horizont celé scény. Ověřeno v DOSBoxu ve městě na Nakiridaei.
- **Zorné pole 3D.** Vodorovně 44,2° podle `Init_3DM_` (polovina šířky na 208/512 hloubky); dřívější široký pohled (61° vertikálně) jde zapnout v nastavení. Objekty s `OBJECT_DISTORTION` leží naplocho na podlaze nebo stropě (`ExpandObjectGroup_`).
- **Knihovna 3DM.** Zdrojový kód enginu chybí, ale `MS-DOS/051195/3DM.LIB` (Watcom OMF) obsahuje kód i názvy funkcí. Rozbor: vlastní parser OMF vytáhne kód, publics a fixupy, `clang -target i386-pc-linux-gnu` zabalí kód do ELF a `objdump -d -M intel` ho disasembluje s popisky cílů. Klíčové funkce: `Init_3DM_` (projekce), `ExpandObjectGroup_` a `m_DrawObject_` (objekty, stín), `m_FindVisibleObjects_` (strany stěn), `m_DrawBackground_` a `DrawNonlinearBackground_` (obloha).
- **Noc ve 2D** (`save.001`, mapa 201 v 1–2 h) odpovídá DOSu v mezích měření; kouzlo Světlo se na mapách se střídáním dne a noci neuplatní (`2D_MAP.C`). Případný rozdíl do 15–20 % nebyl prokázán, výřezy mapy se lišily.
- **Videa.** Úvod a závěr z `videos/` (MP4). Úvod se přehraje při spuštění po kliknutí na výzvu, jako `MAIN.C` (lze vypnout v nastavení), a oba jdou pustit z úvodní obrazovky.

## Požadavky z `prace.md` a `nth.md`

Prototyp zatím vypadá jako vývojářský průzkumník map. Následující fáze ho mění na hru s rozhraním podle originálu. Fáze 12, 13 a 15 předcházejí dokončení fáze 11, protože vydání bez herního rozhraní a plnohodnotného boje nedává smysl.

### Fáze 12 · Herní rozhraní podle originálu

**Postup.** Úvodní obrazovka jako rozcestník: **Nová hra**, **Pokračovat**, **Načíst**, **Nastavení**. Herní obrazovka s pohledem na mapu a spodním pásem rozděleným na dvě poloviny: vlevo portréty družiny se zdravím a magií, vpravo informace (čas, peníze, zásoby, texty k akcím). Pravý klik do pohledu otevírá kontextové menu akcí (prozkoumat, použít, mluvit, použít předmět, tábořit, hlavní nabídka), pravý klik na portrét menu postavy (inventář, vůdce). Ovládání WASD a šipkami zůstává. Vývojářské panely (výběr referenčních map, textury, diagnostika) se přesunou do režimu ladění. Při `npm run dev` se data hry načtou automaticky z `original-game-czech-language` bez ručního výběru složky.

**Hotovo, když** lze od úvodní obrazovky začít, uložit, načíst a hrát bez vývojářských panelů a všechny akce jdou vyvolat myší přes kontextové menu i klávesnicí.

**Ověřeno v prohlížeči.** Data se při `npm run dev` načtou bez výběru složky. Úvodní obrazovka, herní rám 3 : 2 s pozadím `SLAB`, portréty se zdravím a magií, kontextové menu na mapě i u portrétu, herní nabídka na **Esc**, deset pozic s uložením a načtením a režim ladění v nastavení. Původní font `FONTS0.XLD` zatím nahrazuje Georgia.

### Fáze 13 · Inventář, osobní batohy a obchod podle originálu

**Postup.** Nahradit společný batoh osobními batohy po 24 slotech, jako v originálu. Obrazovka postavy: vlevo statistiky, uprostřed postava (`FBODPIX`) se sloty výbavy, vpravo osobní batoh s ikonami (`ITEMGFX`), dole stavová lišta s hmotností, penězi a zásobami. Přesouvání předmětů myší mezi sloty, batohy a postavami. Obchod: vlevo zboží obchodníka, vpravo batoh vůdce. Herní podmínky na předměty vyhodnocovat nad celou družinou.

**Hotovo, když** předměty lze nasadit, přesunout mezi postavami, koupit a prodat myší a rozložení batohů přežije uložení a načtení.

**Ověřeno.** Osobní batohy jsou rozložení nad společnou zásobou předmětů, ze které dál čtou události a podmínky. Nové předměty dostane nejdřív vůdce, rekrut si přinese vlastní batoh. Postava `FBODPIX` a ikony `ITEMGFX` se kreslí v paletě 19, ve které mají správné barvy. Test ověřuje sundání do slotu, předání, přesun, nasazení a zahození; v prohlížeči prošel inventář Toma a obchod u Baggy. Obrazovka postavy má rozložení podle `INVITEMS.C` (souřadnice 360 × 240, předlohy v `grafika/`) a původní font: zvětšený portrét (`Draw_enlarged_block`), postavu z vlastního obrázku těla, tři stránky I–III (přehled, vlastnosti a dovednosti, podmínky, jazyky a dočasná kouzla) a váhu podle `PRTLOGIC.C Get_carried_weight`. Předměty se přenášejí tažením myší i nesením na kurzoru. Bojovou formaci jde upravit a ukládá se s pozicí; import DOS savu přebírá formaci i dočasná kouzla postav.

### Fáze 14 · Import DOS savů

**Postup.** Načíst `SAVES/SAVE.0xx` z původní hry: hlavičku, polohu, čas, příznaky, družinu, batohy, změny map a stav NPC. Převést je do webového stavu a uložit do slotu. Formát ověřit na savech pořízených v DOS verzi na známých místech.

**Hotovo, když** DOS save z Toronta, Jirinaaru a Belovena otevře stejnou mapu, polohu a družinu a navazující události se chovají stejně jako v DOSu.

**Rozpracováno.** Importér `dos-save.ts` čte hlavičku verze 138 podle UAlbionu (čas, mapa, poloha, směr, členové), bitová pole příznaků, řetězců, odstraněných NPC, truhel a dveří, počítadla, trvalé i dočasné změny map a vložené XLD s listy postav, truhlami, obchodníky a NPC. Každý vložený archiv má v savu hlavičku s velikostí, kategorií a rozsahem ID. Test ověřuje dva skutečné savy z DOS verze (Toronto na začátku a Beloveno po svatyni, `tests/fixtures/dos-saves`, mimo git): polohu, družinu, příznaky, počítadlo kapitoly Maini, změněné sady událostí NPC i změny map. Známá slova a navštívené větve rozhovorů se nepřebírají. Ve 3D mapě se přebírá přesná poloha a úhel kamery (`Party_data.Player_X/Z`, `Camera_angle`) a kouzlo Světlo.

### Fáze 15 · Souboj, magie a animace boje

Boj z fáze 9 je zatím funkční model nad mřížkou tlačítek. Do hry podle originálu chybí:

- **Souboj.** Bojová obrazovka jako v originálu: pozadí `COMBACK` přes celý pohled, nepřátelé jako sprity `MONGFX` v perspektivě, družina dole, ovládání pravým tlačítkem na postavu a pole (pohyb, útok, kouzlo, použít předmět, ustoupit). Úplná pravidla z `COMBAT` zdrojů: počet útoků za kolo, kritické zásahy, zásah a obrana podle dovedností, munice a dvouruční zbraně, morálka a útěk nepřátel, pomocné tahy nepřátel (AI podle typu), boj iniciovaný NPC na mapě, zkušenosti a postup na další úroveň s výcvikovými body.
- **Magie.** `SPELLDAT.DAT` má 210 míst, definovaných je 85 a obsluhu má podle `MAGIC.C` (`Spells_per_class`, `Spell_handler_lists`) 56: třídy 0–3 (1–21, 31–41, 61–70, 91–105) a příšeří třída 5 (151–154, obsluha `C4_*` z `COMMAG4.C`). Třídy 4 a 6 jsou v této verzi prázdné. Port obsluhuje všechna. Zbývá ověřit pravidla na konkrétních kouzlech v DOS verzi.
- **Animace boje.** Snímky útoku, zásahu a smrti nepřátel z `MONGFX`, animace kouzel (`COMGFX`), projektily, otřesy a záblesky, zvuky boje ze `SAMPLES`, plovoucí čísla poškození a plynulý průběh kola místo okamžitého výpisu do logu. Rychlost přehrávání nastavitelná, s možností přeskočit.

**Hotovo, když** střetnutí z kampaně (Skrinni, Argim, kenget, závěrečné souboje) proběhnou na bojové obrazovce s animacemi, každé kouzlo, které postava během hry získá, má účinek odpovídající DOS verzi a výsledky rozsahů poškození sedí s měřením v originálu.

**Rozpracováno.**

- **Bojová obrazovka.** Bojiště `Battlefield` kreslí pozadí `COMBACK` a nepřátele ze `MONGFX` v perspektivě. Používá snímky a stíny podle animačních sekvencí z `MONCHAR` (chůze, útok zblízka a na dálku, kouzlo, zásah, smrt, ústup) a měřítko příšery. Kolo se přehrává po událostech s plovoucími čísly, zábleskem, otřesem a kruhy kouzel. Rychlost přehrávání jde nastavit (normální, rychlá, bez animací) a kolo lze přeskočit. Pravé tlačítko na poli otevře nabídku akcí.
- **Útoky podle `COMACTS.C`.** Počet útoků za kolo (×2 při zrychlení), zásah podle dovednosti, kritický zásah (ne na závěrečné příšery) a poškození `rnd50–100 %(poškození + síla/25 + dočasné kouzlo) − rnd50–100 %(ochrana + dočasné kouzlo)` odpovídají `Do_close_range_attack`, `Do_long_range_attack` a `Calculate_afflicted_damage`. Poškození počítá všechny předměty na těle včetně střelné zbraně (`Get_damage`), munice se odebírá před výpočtem, slepota (stav i kouzlo) půlí obě útočné dovednosti (`Get_skill`). Berserk násobí vlastní sílu, tři bojové dovednosti a poškození postavy 150 % a na konci boje nebo efektu je dělí zpět (`× 100 / 150`), takže lichá hodnota trvale ztratí bod. Prokleté předměty bonusy k vlastnostem, dovednostem a max. životům a magii odečítají (`Get_attribute`, `Get_skill`, `Get_max_LP/SP`). Ověřeno v `MAIN.EXE` v1.38 (`0x35c77..0x375e5`, `Packet_empty` `0x4a49c`): žádný z těchto getterů příznak `BROKEN_ITEM` (`0x02`) nekontroluje — v originálu se rozbité předměty z těla při zničení hned přesouvají do kořisti (`0x4fa8a`) a nejde je nasadit zpět; port je navíc preventivně vynechává.
- **Chování příšer** (`monster-ai.ts` podle `MONLOGIC.C`). Na začátku kola rozhodne taktika příšery (`Character_data.Tactic_index`) mezi útokem a obranou: výchozí porovná nebezpečí (průměr podílu padlých příšer a ztracených životů) s odvahou, Rinrii útočí jen dokud žijí všechny příšery, Kritah podle poměru sil, životů a řady, kouzelník s magií se drží v řadách 0–1, závěrečné příšery útočí vždy. Útok zkouší kouzlo, dálku a blízko v pořadí z tabulky 16 hodnot (6 : 6 : 4); kouzla jen z první známé třídy s nepřátelským cílem (náhodný nepřítel, plnější řada 3 nebo 4, všichni), neúspěšný pokus schopnost kouzlit odebere. Bez nepřítele na dosah příšera jde ke sloupci náhodné postavy, obrana z řady 0 utíká, jinak ustupuje. Dosah pohybu podle `Get_movement_range`: příšery řady 0–3, družina 3–4, přes obsazená pole, cíle zabrané jinými příšerami v kole se vynechají. Zbývá: výběr cíle Kizz a AI, účinky zásahu Warniak 1–3 a AI, výměna zbraně (`Search_and_equip_new_weapon`).
- **Postup na úroveň.** Řídí se podle `PRTLOGIC.C`. Potřebné zkušenosti jsou `Level_start_EP[profese] × Level_factors[úroveň]`, maximum je úroveň 50. Přírůstky životů, magie, výcvikových bodů a útoků za kolo se čtou z listu postavy (`Special[5]` na 0xE2). Postup se hlásí systémovými texty 748–750 po boji i po změně zkušeností událostí.
- **Magie.** Účinky kouzel podle `COMMAGIC/COMMAG0–4.C` a `COMBAT.C` z 22. 11. 1995 (nejbližší verze vydané hře) a `SPELLS.C`:
  - poškození `max(síla × základ / 100, 1)`,
  - obrana `síla − odolnost vůči magii`,
  - síla kouzla roste o magický talent × 4 (ověřeno v `MAIN.EXE` v1.38 `0x60390`/`0x60408`; starší zdroje měly × 2),
  - chybějící magické body se platí životem (`Calculate_required_LP`).
  - Nově přibyla tato kouzla:
    - trnová past (ochromení), Houbovitost, léčení stavů, Regenerace;
    - Hněv Bohyně (náhodná část nepřátel), Dráždění;
    - vyhánění démonů;
    - bleskové pasti a miny (pole a řada);
    - Kamulosův pohled;
    - kouzla příšer (panika, otrava, podráždění, nemoc).
  - Závěrečné příšery (`END_MONSTER`) odolávají okamžitému zničení i panice.
  - Zrychlení, zmrazení, oslepení a Berserk jsou dočasné efekty podle `COMBAT.C`. Trvají `max(síla × 10 / 100, 1) + 1` kol, zmrazení `max(síla × 3 / 100, 1) + 1`, a odpočítávají se na konci kola. Mrazivá kouzla zraní hned při seslání: Zmrzlá lavina a Zmrzlá štěpina nejvýš 27 (štěpina v originálu používá konstantu laviny), Zmrzlý krystal 18. Houbovitost zraní až za 120, krádež života a magie bere až 30 %. Berserk stojí 25 % aktuálních životů a dává 150 % síly, bojových dovedností a poškození. Spánek trvá do prvního zásahu.
  - Teleport přesune vybranou postavu nebo příšeru na volné pole její strany.
  - Pasti podle `COMBAT.C`: Trnová past (14), bleskové pasti (97, 98) a miny (99, 100) položí past na pole nebo celou řadu z polí 0–23 (`COMBAT_MONSTER_MASK`). Past se spustí jednou za kolo v `Handle_combat_environment_events` (mezi tahy podle rychlosti 51) na každém, kdo na ní stojí, i na vlastní družině: hláška 414, poškození `max(síla × základ / 100, 1)` po magické obraně (24, 30, 42). Trnová past a miny po spuštění zmizí, bleskové pasti zůstávají. Odstranění pasti (15, 105) past z pole odstraní. Při shodné rychlosti 51 je pořadí v originále dané nestabilním Shellsortem, port spouští pasti před postavami s rychlostí 51.
  - Síla proti magické obraně podle `COMMAG0–3.C`: Úder blesku (92) obranu nepočítá vůbec. Zmrzlý krystal a lavina (7, 8) a oslepující paprsek a bouře (11, 12) obranou jen zjišťují, zda zaberou, a zmrazení, poškození i oslepení pak počítají z plné síly.
  - Dočasná kouzla postav (`Party_data.Temporary_spells`: útok, obrana, odolnost vůči magii) přidávají v boji svou sílu v % k poškození před rozptylem, k ochraně a k odolnosti (`COMACTS.C Calculate_afflicted_damage`, `MAGIC.C Handle_magical_defense`). Magický štít (66) a Osobní ochrana (103) zakládají členům družiny obranu a odolnost se silou kouzla, které přetrvají i po boji; aktivní kouzlo se neobnovuje (`Set_member_temporary_spell`). Délka je `max(síla × 10 / 100, 1)` hodin a **ověřená ve verzi 1.38** (DOS savy 12 a 13 z 25. 11. 2026: Magický štít síly 3 seslaný v 8:26 má 1 hodinu a v 9:00 už není). Hodina ubývá při každé celé hodině (`GAMETIME.C Next_hour` → `MAGIC.C Update_temporary_spells`), stejně jako u Světla (333 → 332 h). Údaj „(N hodin)“ v inventáři DOSu délku neukazuje: `Get_member_temporary_spell_duration` vrací sílu, takže snímky z 25. 11. 2026 („3% (3 hodin)“, „4% (4 hodin)“) potvrzují jen sílu.
  - Příšeří kouzla Panika, Jedovatý vánek, Dráždění a Morový vánek mají čísla 151–154 (třída 5); dříve je port omylem hledal na 121–124, takže příšery 35–37 nekouzlily. Příšery volí jen kouzla s nepřátelským cílem (`MONLOGIC.C`), pasti ani jejich odstranění nesesílají.
  - Kouzla z nasazených magických předmětů mají pevnou sílu 50 (`MAIN.EXE` `0x5fe34`) a spotřebují náboj.
- **Magie mimo boj** (`magic.ts`, podle `MAGIC.C` a `SPELLS.C`):
  - Nabídka **Kouzlit** u portrétu nabízí jen kouzla povolená pro typ mapy (město, kobka, divočina, interiér, loď).
  - Funguje léčení, léčení stavů, Regenerace, Životabudič, Zotavení se a Světlo. Světlo osvětluje tmavé mapy podle své síly (`lighting.ts`) a trvá tolik hodin, kolik má síly. Ubývá při každé celé hodině (`GAMETIME.C Next_hour`, ověřeno DOS savy 12 a 13).
  - Pohled na mapu ve 3D ukáže půdorys s postavami a nestvůrami, ve 2D vypíše původní text 600.
  - Svitky učí kouzla podle profese, známé školy a úrovně a pak zmizí. Magické předměty sesílají kouzlo z inventáře.
- **Služby míst** (`places.ts`, podle `PLACES.C`): výcvik dovedností za výcvikové body, léčení životů a stavů, odstranění prokletých předmětů, prozkoumání, dobití, výuka kouzel a oprava. Platí původní ceny a systémové texty.
- **Zvuk.** Při sesílání kouzla hraje vzorek 38 jako v originálu. Zbývající zvuky boje (zásahy, příšery) ve zdrojích z 12. 10. 1995 nejsou: `Break_combat_items` je tam vypnuté.

**Kde pokračovat.** Pravidla boje se přenášejí srovnáním obsluhy ve zdrojích (`COMBAT/COMACTS.C`, `COMBAT/COMBAT.C`, `COMBAT/MONLOGIC.C`, `COMMAGIC/COMMAG0–4.C`, `MAGIC.C`, `PRTLOGIC.C` ve verzi z 5. 11. 1995, s obsluhou kouzel shodnou s verzí z 22. 11.) s `combat.ts`, `monster-ai.ts` a `magic.ts`. Herní logiku jde z funkcí vytáhnout bez kódu animací (`COMOB`, `behav`, `Play_sound`), soubory jsou v rozšířeném ASCII z DOSu s konci řádků CRLF (`LC_ALL=C grep -a`). Každé pravidlo dostane test v `tests/adventure.test.mjs`. Pořadí dalších kroků:

1. **Chování příšer, krok 2** (`MONLOGIC.C`): výběr cíle Kizz a AI, výsledky útoků Warniak 1–3 a AI (konec boje) a výměna zbraně `Search_and_equip_new_weapon` včetně zbraně na munici jsou hotové.
2. **Délka Magického štítu a Osobní ochrany** ve verzi 1.38: **ověřeno** savy z DOSu (`node tools/dosbox/temp-spells.mjs`). Síla 3 dává 1 hodinu, která skončí na nejbližší celé hodině. Port odpočítává dočasná kouzla i Světlo po celých hodinách.
3. **Rozbité předměty** (hotovo podle chování vydané hry): po boji do batohu majitele, nejdou nasadit, opraví je řemeslník.
4. **Party v panice nebo šílenství** (hotovo): `COMBAT.C Select_uncontrollable_action`, `Select_panicked_action` a `Select_crazy_action`.
5. **Animace a zvuky boje** podle prvního odstavce této fáze. Časování bojové obrazovky ověřeno v `MAIN.EXE` v1.38 (`Update_Combat_display` `0x4af35`): na 60Hz časovači aktualizuje COMOB efekty každé 3 ticky (50 ms, 20 Hz) a animace monster/postav každých 9 ticků (150 ms, 6,67 Hz).

### Fáze 16 · 3D obraz podle enginu 3DM a srovnání s DOSem

Fáze navazuje na fázi 11 a mění odhady 3D obrazu na výpočty přímo z enginu. Zdrojový kód 3D enginu (3DM, Jürgen Friedrich) mezi zdroji chybí, ale `original-source-code/MS-DOS/051195/3DM.LIB` obsahuje zkompilovaný kód s názvy funkcí a proměnných. Co z něj jde vyčíst, je přesné; co nejde, ověřujeme v DOSBoxu.

**Hotovo:**

- **Import DOS savu** bere u 3D map přesnou polohu a úhel kamery (`Party_data.Player_X/Z` na 0xAC/0xB2, `Camera_angle` na 0xB8, převod `x = X / velikost políčka`, `z = výška mapy − Z / velikost políčka`) a kouzlo Světlo (0x12).
- **Zorné pole** 44,2° vodorovně (`Init_3DM_`: polovina šířky na 208/512 hloubky), přepínač „Široké zorné pole ve 3D“ vrací dřívější vzhled portu.
- **Cyklování barev** ve 2D i 3D podle `COLOURS.C Cycle_colours` v taktu `animationTicks` mapy; animace stěn ve 3D běží ve stejném taktu.
- **Ploché objekty** (`OBJECT_DISTORTION`, maska `0x04`) leží na podlaze nebo stropě (`ExpandObjectGroup_`); dotýká se 16 labyrintů.
- **Stín se vzdáleností** přesně podle `GetShadeTable_`/`m_DrawObject_` a `3D_PREP.C Calculate_shade_function`, se stranami stěn podle `Shade_offsets`.
- **Obloha a pozadí** podle `DrawBackgroundPicture_` a `DrawNonlinearBackground_`, `Horizon_Y` labyrintu posouvá horizont celé scény.
- **Objekty bez stínu.** Příznak `OBJECT_NO_SHADING` (maska `0x02`) vypíná stínování objektu se vzdáleností. V originále ho `ExpandObjectGroup_` předává do `m_DrawObject_` jako příznak `0x08`.
- **Hloubka pohledu.** Vzdálená rovina kamery používá `View_depth` labyrintu v políčkách (12–35 v českých datech). Za ní je vidět pozadí.
- **Pohled nahoru a dolů.** Page Up, Page Down a svislé tažení posouvají horizont i pozadí po čtvrtinách výšky okna. Webové pozice ukládají `horizonY`. V `MAIN.EXE` v1.38 `M3_ModInit` (`0x19976..0x19a00`) sice při načtení kopíruje `Party_data.Camera_height` (`0x153be4`) i `Horizon_Y` (`0x153be6`), ale `3DM` výšku vzápětí omezuje proti `Window_height` (`0x94b74`) a v DOSBoxu na savu s hodnotou −94 hra ukazuje horizont labyrintu, takže DOS import ponechává horizont labyrintu.
- **Vzdálené objekty se nevynechávají.** `m_DrawObject_` sice nekreslí objekt se stupněm stínu 64 a víc (kromě příznaků `0x60`), ale `Calculate_shade_function` zapisuje nejvýš `MAX_3D_SHADE_LEVELS` = 63 a objekty žádný posun nepřičítají; větev se v této verzi neuplatní. Na stupni 63 je objekt celý v barvě tmy, v portu stejně.
- **Průhledné stěny** (`TMtransparent_`): nenulové texely kreslí texturu, nulové přemapují pozadí tabulkou stěny z `3D_PREP.C Calculate_shade_tables_for_transparent_walls` (nejbližší barva palety v polovině cesty k barvě průhlednosti, `FINDCOL.C`). V původním vzhledu se obraz za stěnami zkopíruje a barva pozadí se v paletě převede na číslo barvy, HD vzhled míchá plynule.
- **Stínovací tabulky** (`shade-table.ts`, `3D_PREP.C Calculate_shade_table`): ztmavení k cílové barvě labyrintu (dříve pevná šedá), nejbližší barva palety, barvy 192–255 mimo města a divočinu bez stínu, úroveň 63 barva 0, cyklování tabulkou u palet cyklovaných ve 3D. Původní vzhled 3D je tak celý v barvách palety (ověřeno na snímku mapy 150: 100 % pixelů).
- **Stropy ve městech a divočině** (příznak `MapIsCity` pro `CITY_MAP` a `WILDERNESS_MAP`) a povrchy s příznakem bez stínu (`Floor_3D.Flags`, maska `0x02`).
- **Tma ověřena v `MAIN.EXE` v1.38 i DOSBoxu:** `Get_target_shade_factor` (`0x1a9a4..0x1ac50`) je v binárce bitově shodný s C zdrojem (`Max = max(0, 1096 − Lab.Shade_factor)`, Iskai +25, kvadratická křivka `light − light² / 200`, krok přechodu ±20 za snímek). V podzemí 123 při kouzle Světlo 10 % a louči (síla 50, `Shade_factor` 725) byl poměr jasu DOSBox/port ve všech vzdálenostech stálý (0,68–0,72), což odpovídá scanline ztmavení DOSBoxu (~0,74).
- **Časování a rychlosti ověřené v `MAIN.EXE` v1.38:** systémový časovač běží přesně na **60 Hz** (`AIL_set_timer_frequency` `0x109e1` = 60, fallback PIT `0x89834` dělitel `0x4DAE` = 19886 → 60,001 Hz). 2D smyčka drží 3 ticky = 50 ms (20 fps), krok herních hodin `SUBSTEPS_PER_STEP = 1600` trvá ve 3D `160` ticků (`2666,7 ms`), ve 2D `400 ms` (velká postava) a `800 ms` (malá postava). 3D pohyb (`3D_MOVE.C` `0x1dbf2..0x1e52d`) je nezávislý na `LABDATA.Square_size` (`speed / 4096` polí/tick): klávesnice 2,43 / 1,46 / 0,98 polí/s a 0,92 rad/s, myš 3,37 / 2,20 / 1,46 polí/s a 1,38 rad/s. 3D NPC (běžná i pronásledující, v1.38 `0x41d03` obě `30`) chodí `360` 3D j./s (závisí na `Square_size`: 128/256/512/1024); 2D NPC chodí 1 pole za herní krok (`400`/`800 ms`), pronásledující 2D NPC (`0x40e25`) rychlostí hráče (`200`/`400 ms`).
- **Mapa 123** (podzemí s troskami raketoplánu) se načte i přes neplatný odkaz na skupinu objektů 65 na (25, 40); v DOSu tam nic není a průchod je volný.

**Jak rozebrat 3DM.LIB.** Knihovna je ve formátu Watcom OMF (moduly `export`, `3dm_1`–`3dm_3`, `text`, `dng32`, `poly32`, `tpoly32`, `graph32`, `comp32`). Postup, který se osvědčil:

1. Krátký parser OMF (záznamy THEADR 0x80, LNAMES 0x96, SEGDEF 0x98/0x99, EXTDEF 0x8C, PUBDEF 0x90/0x91, LEDATA 0xA0/0xA1, FIXUPP 0x9C/0x9D, zarovnání modulů na velikost stránky knihovny) vytáhne kód segmentu `_TEXT`, veřejné symboly a cíle fixupů.
2. Kód se zabalí do assembleru (`.incbin` mezi popisky veřejných symbolů), `clang -target i386-pc-linux-gnu -c` z něj udělá ELF a `objdump -d --no-show-raw-insn -M intel` ho disasembluje.
3. Ke každé instrukci se připíše cíl fixupu (např. `; -> _ShadeFactor`, `; -> TMsprite_`), bez toho jsou adresy proměnných nulové.

Skripty: `python3 tools/3dm/disasm.py original-source-code/MS-DOS/051195/3DM.LIB <složka>` vytvoří `<modul>.asm` pro každý modul (parser je `tools/3dm/omf.py`). Užitečné proměnné: `_CmToUnitsLog2` = 1 (2 jednotky na cm), `_ShadeLog` = 11, `_xFaktor`/`_yFaktor` (projekce), `_ViewWidthAngle`; pole `I3DM` podle použití: 0x14 výška kamery, 0x16 `Horizon_Y`, 0x18 `Horizon_offset`, 0x1A `Horizon_angle_factor`, 0x1C/0x1D barva oblohy a podlahy, 0x4C `Shade_factor`, 0x4E–0x55 `Shade_offsets`, 0x56 obrázek pozadí, 0x5A/0x5C jeho šířka a výška, 0x62 `Shade_function`.

**Jak srovnávat s DOSem.** DOS hra běží v DOSBoxu z `~/albion-dos` (savy v `~/albion-dos/SAVES`). Hráč nastaví scénu a uloží; port načte tentýž save přes import DOS savu a vyrenderuje stejný záběr (lokální dev server a Chrome bez okna přes DevTools protokol). Snímá se jen okno DOSBoxu: `tools/dosbox/capture.sh <snímek.png>` vezme jeho souřadnice z `tools/dosbox/window.js` (`CGWindowListCopyWindowInfo` přes `osascript`) a `ffmpeg -f avfoundation` ořízne obrazovku na okno (souřadnice × 2 na Retině). Skript v portu spustí `node tools/browser/cdp.mjs <url|-> <skript.js> [snímek.png]` v Chromu s `--remote-debugging-port=9333`. 3D okno DOSu je 360 × 192 bodů. DOSBox kreslí každý řádek třikrát a dva z nich tmavší, takže průměrný jas jeho snímků je asi 0,74 skutečného (ověřeno na portrétech). Snímky z DOSBoxu se po vyhodnocení mažou.

**Zbývá** (seřazeno podle dopadu):

- **Kampaň** má souvislý test od nové hry až po použití Semínka v reaktoru a epilog na mapě 174 (viz `ALBION-POKRYTI-KAMPANE.md`). Animace závěru jsou popsané ve fázi 11. Volitelné podzemí 123 (chronometr, náboje, léky, truhly vraku, jídlo a zával) má vlastní test.

**Prostředí vývoje.** Složky `videos/`, `music/`, `fonts/`, `hd/` a `tests/fixtures/dos-saves/` jsou mimo git (viz README, oddíl Data hry a autorská práva). Původní zdroje lze pro studium umístit do `original-source-code/` (mimo git), úplné zdroje verze 5. 11. 1995 jsou v `MS-DOS/051195/ALBION/SRC`.

### Po dokončení hry

- **Export dat** (`nth.md`): skript převede grafiku do PNG, tabulky do JSON, zvuky do OGG a videa `SMK` přes ffmpeg. Hra pak bude volitelně číst exporty místo XLD.
- **HD textury** po vzoru [AlbionHiRes](https://github.com/IS4Code/AlbionHiRes).
- **Nastavení obtížnosti**: násobič zkušeností, počtu útoků a poškození.

## Jak budu fáze ověřovat

- Ke každému novému pravidlu vybrat konkrétní příklad z originálu. Zapsat výchozí stav, akci a očekávaný výsledek včetně mapy, souřadnic a čísla události, pokud pomáhají s reprodukcí.
- Kontrolovat postup na třech úrovních. Parser správně přečte data, herní pravidlo změní očekávaný stav a akce funguje běžným ovládáním v prohlížeči.
- Před uzavřením fáze spustit sestavení a zopakovat související starší průchody. Mapy 144, 156 a 157 zůstanou krátkými kontrolami dveří, příznaků a přechodů.
- Rozsah upřesňovat podle skutečných závislostí kampaně. Nejisté jsou hlavně příkazy v pozdějších úkolech, detaily bojových pravidel a přesnost 3D obrazu. Proto fáze uzavírá ověřený výsledek. Import původních DOS pozic je samostatný úkol po dokončení webového ukládání.
