# Gemini AI Verification Cloud Functions

This folder contains two Firebase Cloud Functions (v2, callable) that analyze and verify user identity photos using the Gemini Vision API without ever exposing the API key in the client app:

- `verifyIdentityImage` — Checks image clarity, confirms document/selfie type (including rotated/glare-heavy Egyptian national IDs), extracts masked metadata (never returns the full 14-digit ID number), and returns Egyptian Arabic feedback.
- `compareIdentityImages` — Provides a second-opinion face comparison between the live selfie and the front of the ID card when on-device `face-api.js` matching is uncertain.

## Setup & Deploy

1. Install dependencies:
   ```bash
   npm --prefix functions install
   ```
2. Store your Gemini API key securely in Secret Manager:
   ```bash
   firebase functions:secrets:set GEMINI_API_KEY
   ```
3. Deploy functions:
   ```bash
   firebase deploy --only functions
   ```

> **Optional:** Override the Gemini model with the `GEMINI_MODEL` environment variable (defaults to `gemini-2.5-flash`).
>
> **Graceful fallback:** If these functions are not deployed yet (or the user is offline), the frontend automatically falls back to the upgraded multi-pass on-device verification (`src/verify.ts`) and routes borderline cases to `pending_review` instead of rejecting the user.
