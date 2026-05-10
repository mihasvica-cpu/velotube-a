# Velotube GitHub repo za Android APK

Ta repozitorij vsebuje:

- `backend/` — Node/Express API iz naloženega ZIP-a, brez `node_modules`.
- `android-app/` — preprosta Android aplikacija, ki kliče backend in prikaže javne videe.
- `.github/workflows/android-apk.yml` — GitHub Actions workflow, ki zgradi APK.
- `backend/schema.sql` — osnovna MySQL shema za API.

## 1. Naloži v GitHub

Ustvari prazen GitHub repozitorij, nato v tej mapi zaženi:

```bash
git init
git add .
git commit -m "Initial Velotube backend and Android APK workflow"
git branch -M main
git remote add origin git@github.com:USER/REPO.git
git push -u origin main
```

Lahko uporabiš tudi skripto:

```bash
./scripts/push-to-github.sh git@github.com:USER/REPO.git
```

## 2. Nastavi API URL za APK

V GitHubu pojdi na:

```text
Settings → Secrets and variables → Actions → Variables → New repository variable
```

Dodaj:

```text
Name: API_BASE_URL
Value: https://your-domain.example
```

URL naj kaže na backend, kjer deluje:

```text
https://your-domain.example/api/health
```

## 3. Zgradi APK

V GitHubu pojdi na:

```text
Actions → Build Android APK → Run workflow
```

Po koncu bo APK v artifactu:

```text
velotube-debug-apk
```

To je debug APK, primeren za testno namestitev. Za Google Play potrebuješ release signing.

## 4. Backend

```bash
cd backend
cp .env.example .env
npm install
npm start
```

Pred zagonom uvozi `backend/schema.sql` v MySQL bazo in izpolni `.env`.

## Opombe

- Iz naloženega ZIP-a ni bilo mogoče neposredno zgraditi APK-ja, ker je ZIP vseboval backend, ne Android projekta.
- Android aplikacija je zato narejena kot osnovni native odjemalec za tvoj obstoječi API.
- Za produkcijo uporabi HTTPS in dolg `JWT_SECRET`.
