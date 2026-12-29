<p align="center">
  <img src="public/bekijk-splash-1920x1080.png" alt="BEkijk" width="100%">
</p>

<h3 align="center">De Belgische tv-gids voor je grote scherm 🇧🇪</h3>

<p align="center">
  <img src="https://img.shields.io/badge/Android%20TV-6.0%2B-3DDC84?logo=android&logoColor=white" alt="Android TV 6.0+">
  <img src="https://img.shields.io/badge/Kotlin-Compose%20for%20TV-7F52FF?logo=kotlin&logoColor=white" alt="Kotlin">
  <img src="https://img.shields.io/badge/Web-React%20%2B%20TypeScript-61DAFB?logo=react&logoColor=black" alt="React">
  <img src="https://img.shields.io/badge/status-in%20ontwikkeling-FFD21F" alt="In ontwikkeling">
</p>

Zien wat er nu op tv is, en met één klik op de afstandsbediening kijken. BEkijk zet de Vlaamse en Franstalige zenders overzichtelijk op één tijdlijn.

## ✨ Wat kan BEkijk?

| | |
|---|---|
| 📺 **Tv-gids** | Alle zenders op één gedeelde tijdas, met een vaste gele "Nu"-lijn |
| ▶️ **Live kijken** | Een aantal zenders speelt rechtstreeks in de app |
| 📻 **Radio** | Een eigen sectie met Belgische radiozenders |
| 🚀 **Doorstarten** | Andere zenders openen via de app van de omroep (VRT MAX, VTM GO, RTBF Auvio, …) |
| 🔙 **Terug naar nu** | Ver vooruit gebladerd? De terugknop brengt je naar het huidige tijdstip |

## 🖼️ Zo ziet het eruit

![De tv-gids met de gele Nu-lijn](docs/tv-gids.png)

![De radiosectie met live zenders](docs/radio.png)

## 📲 Installeren op Android TV / Google TV

Bouw de APK:

```bash
git clone https://github.com/Mojo2003/BEkijk.git
cd BEkijk/android-tv
gradle assembleDebug
```

Zet ontwikkelaarsopties en foutopsporing aan op je tv, en installeer:

```bash
adb connect <IP-VAN-JE-TV>:5555
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Liever Android Studio? Zie [android-tv/README.md](android-tv/README.md).

## 🌐 Webversie

Met [Bun](https://bun.sh/):

```bash
bun install
bun run dev
```

Open daarna het adres dat in je terminal verschijnt.

## ⚙️ Hoe werkt het?

| Bestand | Wat het doet |
|---|---|
| `fetch_epg.py` | Haalt de programmagegevens op en maakt `guide.json` |
| `.github/workflows/update-epg.yml` | Ververst de gids automatisch, twee keer per dag |
| `channels.json` | De zenders in de tv-gids |
| `android-tv/app/src/main/assets/live.json` | De live tv- en radiozenders |

### Een live zender toevoegen

Voeg in `live.json` een regel toe:

```json
{"id": "mijnzender", "name": "Mijn Zender", "section": "tv", "shortName": "MIJN TV", "accentColor": "#3B82F6", "urls": ["https://voorbeeld.be/live/index.m3u8"]}
```

`section` is `tv` of `radio`. Een tweede link in `urls` dient als reserve. De app haalt de lijst van de `main`-branch, dus voor een nieuwe zender is geen nieuwe APK nodig.

### Tests

```bash
python -m unittest discover -s tests
```

## 🗺️ Op de planning

- Een sectie **Nieuws**

## ℹ️ Goed om weten

BEkijk is een onafhankelijk project en is niet verbonden aan de vermelde omroepen. Zendernamen, merken en uitzendingen zijn eigendom van hun rechthebbenden. De programmagegevens komen van [open-epg.com](https://www.open-epg.com/). Sommige streams zijn alleen in België beschikbaar of werken tijdelijk niet.

## 📄 Licentie

Er is nog geen licentie toegekend.
