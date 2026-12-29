export const cma = `AI Realtor Challenge VIP
CMA prompt for MLS data

Use this with an export from your MLS. Remove owner names, phone numbers, showing instructions and anything your MLS rules say you can't share. Check every number against the MLS before you send anything to a client. This is a first draft for you, not an appraisal.

Step 1. Pull the data
In your MLS, search sold listings within [radius] of [subject address] from the last [6] months, plus active and pending listings. Match property type, bedrooms within 1, and square footage within 20%. Export to CSV with: address, status, list price, sold price, list date, sold date, days on market, beds, baths, square feet, lot size, year built, garage, basement, condition notes.

Step 2. Paste this prompt with the CSV
You are helping a real estate agent prepare a comparative market analysis.
Subject property: [address], [beds] bed, [baths] bath, [square feet] sq ft, built [year], lot [size], features [garage, basement, updates], condition [notes].
Here is my MLS export: [paste CSV].
1. Pick the 3 to 6 sold listings closest to the subject. Explain why each was picked in one line.
2. For each one, list the differences from the subject (size, beds, baths, lot, age, condition, features) and suggest an adjustment for each, showing your reasoning. Mark any adjustment you are unsure of.
3. Give an adjusted value range for the subject, a likely list price range, and price per square foot.
4. Summarize the active and pending listings: what the subject competes with right now.
5. Give average days on market and sold-to-list price ratio for the comps.
6. List anything I should double-check before sharing.
Use only the data I gave you. Do not invent sales or numbers.

Step 3. Turn it into a client summary
Write a one-page summary for [seller first name] in plain English: the price range, the 3 strongest comps with one line each, what's competing right now, and two questions to ask at our meeting. Keep it under 300 words. No guarantees about sale price or timing.

Step 4. Follow-up text after the CMA
Write a short text to [seller first name] saying the market report for [address] is ready, with one interesting fact from it, and asking for a good time this week to walk through it. Under 40 words.
`;
