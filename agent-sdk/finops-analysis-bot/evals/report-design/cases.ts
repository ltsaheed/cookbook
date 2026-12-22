import type { DesignCase } from "./case-rows.js";
import { distortedCases } from "./distorted-cases.js";
import { ordinaryCases } from "./ordinary-cases.js";
import { rejectCases } from "./reject-cases.js";

export const designCases: DesignCase[] = [...ordinaryCases, ...distortedCases, ...rejectCases];
