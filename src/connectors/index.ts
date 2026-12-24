import { googleDrive } from "./google-drive.ts";
import { keka } from "./keka.ts";
import { metaAds } from "./meta-ads.ts";
import { razorpay } from "./razorpay.ts";
import { shopify } from "./shopify.ts";
import type { Tool } from "./types.ts";

/** The tools a company can connect. Which department each belongs to is a rule of the database too (wf._lk_home). */
export const TOOLS: readonly Tool[] = [shopify, razorpay, keka, metaAds, googleDrive];
