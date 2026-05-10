# Velotube backend

To je Node/Express API iz naloženega ZIP-a. `node_modules` ni dodan v GitHub, ker se odvisnosti namestijo z `npm install`.

## Namestitev

```bash
cd backend
cp .env.example .env
npm install
npm start
```

Pred zagonom uvozi `schema.sql` v MySQL bazo in izpolni `.env`.

## Pomembno

- Za produkcijo nastavi dolg in naključen `JWT_SECRET`.
- `APP_BASE_URL` naj bo javni HTTPS URL, kjer teče backend oziroma spletna stran.
- V `index.js` endpoint `/api/auth/forgot` trenutno vrača `resetUrl`; to je uporabno za staging, za produkcijo ga raje odstrani iz odgovora.
