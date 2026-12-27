/** Card DN1: imported by both mains before anything else, so that every module finds the wrapped lookup already there. */
import { CloudLookup, installCloudLookup } from "./cloud-lookup.ts";

export const cloudLookup = new CloudLookup();
installCloudLookup(cloudLookup);
