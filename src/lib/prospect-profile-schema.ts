import { z } from "zod";

export const prospectProfileSchema = z.object({
  sellerName: z.string().trim().max(100),
  companyName: z.string().trim().max(160),
  offer: z.string().trim().min(3).max(500),
  benefit: z.string().trim().min(3).max(500),
  targetNiches: z.array(z.string().trim().min(1).max(100)).max(30),
  targetCities: z.array(z.string().trim().min(1).max(100)).max(30),
  excludedNiches: z.array(z.string().trim().min(1).max(100)).max(30),
  minReviews: z.number().int().min(0).max(100000),
  service: z.enum(["websites", "general"]),
});
