import { z } from "zod";

// Our id and version columns are Postgres `integer`. A bigger number can never match a row
// and makes Postgres throw "out of range" (a 500), so reject it as bad input (400).
export const MAX_INT4 = 2_147_483_647;

/** Id / version in a JSON body. */
export const dbId = z.number().int().positive().max(MAX_INT4);

/** Id in a URL path or query string (arrives as text). */
export const dbIdParam = z.coerce.number().int().positive().max(MAX_INT4);
