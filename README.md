# All Hands-arkivet · DigitalTolk

Ett internt arkiv med alla All Hands-möten. Presentationer (slide decks) och inspelningar samlas **per månad**, så att medarbetare snabbt hittar materialet från ett visst möte. Utseendet följer DigitalTolks varumärkesmall (Jost/Figtree, `#231F20` och `#DE5D83`, pratbubblan).

## Funktioner

- **Månadskort per år**, med senaste mötet överst och genvägar till presentation och inspelning.
- **Sök**: på månad och år, och **i texten på alla bilder** (t.ex. "fill rate" hittar rätt möte).
- **Förhandsvisning** i webbläsaren. PowerPoint konverteras automatiskt till PDF vid uppladdning, och en miniatyr görs av första bilden.
- **Inspelningar lagras inte**: bara länken till SharePoint sparas. Behörigheten till själva videon styrs fortfarande i SharePoint.
- **Inloggade** kan ladda upp nya presentationer och lägga till inspelningslänkar. Månaden hittas automatiskt i presentationen men kan också väljas manuellt.
- **Gästläge** ("Hoppa över inloggning") för att komma igång. Gäster kan titta men inte lägga till något. Stäng av med `ALLOW_GUEST=false`.

## Kom igång lokalt

Kräver Node.js 22.13 eller senare, och LibreOffice + poppler-utils för PowerPoint-förhandsvisning.

```bash
npm install
```

```bash
npm start
```

Öppna sedan http://localhost:3000. I testläge (`AUTH_MODE=dev`) loggar man in med bara en `@digitaltolk.com`-adress. **Testläget vägrar starta i produktion.**

## Importera gamla presentationer i ett svep

```bash
node scripts/import.js "/sökväg/till/All Hands.zip" --dry-run
```

`--dry-run` visar vilken månad varje fil hamnar på utan att spara något. Kör sedan utan `--dry-run`. Filer med "new all hands format" i namnet hoppas över (ändra med `--exclude`). Inspelningslänkar kan läggas till samtidigt med `--recordings inspelningar.csv`, med en rad per inspelning:

```
2026-11,https://digitaltolk.sharepoint.com/:v:/s/...,All Hands November 2026
```

## Driftsättning (produktion)

Sätt miljövariabler (se `.env.example`):

| Variabel | Betydelse |
|---|---|
| `NODE_ENV=production` | Slår på säkra cookies, HSTS och kräver riktig inloggning |
| `BASE_URL` | Den publika adressen, t.ex. `https://allhands.digitaltolk.com` |
| `AUTH_MODE=entra` | Inloggning med Microsoft (DigitalTolks Office 365-konton) |
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET` | Från en appregistrering i Microsoft Entra ID. Redirect-URI: `<BASE_URL>/auth/callback` |
| `ALLOWED_EMAIL_DOMAINS` | Standard `digitaltolk.com` |
| `ADMIN_EMAILS` | Kommaseparerade adresser som får ta bort och ändra allt |
| `ALLOW_GUEST` | `true` = visa "Hoppa över inloggning". Sätt `false` när inloggningen är på plats |
| `RECORDING_HOSTS` | Godkända länkdomäner. Standard `digitaltolk.sharepoint.com,digitaltolk-my.sharepoint.com` |
| `DATA_DIR` | Var databasen och filerna sparas. Ska ligga på en disk som säkerhetskopieras |

Kör bakom en HTTPS-proxy (t.ex. Azure App Service, nginx eller Caddy).

## Säkerhet

- **Inloggning**: Microsoft Entra ID (OpenID Connect med PKCE). Kontot måste tillhöra rätt tenant **och** ha en e-postadress på en tillåten domän.
- **Sessioner**: slumpade, HttpOnly- och SameSite-cookies (`__Host-`-prefix i produktion). Bara en hash av sessionen sparas i databasen. Sessioner går ut efter 8 timmar.
- **CSRF-skydd**: alla ändringar kräver en sessionsbunden token och rätt `Origin`.
- **Behörighet**: gäster kan bara läsa. Inloggade kan lägga till, men bara ändra eller ta bort sitt eget material. Administratörer kan ändra allt.
- **Filer** serveras aldrig statiskt. Varje nedladdning behörighetskontrolleras och loggas, och fil-id:n är slumpade och går inte att gissa.
- **Uppladdningar**: filtypen kontrolleras på innehållet, inte namnet (äkta PDF, eller ett PowerPoint-paket). Storleken är begränsad och dubbletter stoppas.
- **Länkar**: bara `https` till DigitalTolks SharePoint godtas, så `javascript:`-länkar och lookalike-domäner stoppas.
- **XSS**: strikt Content-Security-Policy (inga inline-skript eller -stilar, inga externa källor). All text sätts som text, aldrig som HTML.
- **Skrapare och robotar**: `robots.txt` blockerar allt, `X-Robots-Tag: noindex, noai`, kända robotar, skript- och AI-crawlers blockeras, och det finns hastighetsbegränsning per IP (striktare för inloggning, filer och uppladdning). Ingenting kan läsas utan en session.
- **Övrigt**: säkerhetsheaders via Helmet, `Referrer-Policy: no-referrer` (läcker inga SharePoint-länkar), parametriserad SQL och en granskningslogg (`/api/audit`, bara för admin).

> Gästläget gör att vem som helst som når adressen kan titta på materialet. Använd det bara medan sidan ligger på ett internt nät, och stäng av det (`ALLOW_GUEST=false`) så fort Microsoft-inloggningen är konfigurerad.
