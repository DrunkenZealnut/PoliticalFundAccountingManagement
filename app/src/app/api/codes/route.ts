import { NextResponse } from "next/server";
import { createServiceClient, serviceKeyMissingResponse } from "@/lib/api/service-client";

// Server-side route using service role key to bypass RLS
// Code tables are read-only shared reference data
const supabase = createServiceClient();

let cache: { codeValues: unknown[]; accRels: unknown[]; ts: number } | null = null;
const CACHE_TTL = 60 * 60 * 1000; // 1 hour

export async function GET() {
  // service_role 키가 없으면 anon 으로 대체하지 않고 500 으로 멈춘다.
  const keyMissing = serviceKeyMissingResponse();
  if (keyMissing) return keyMissing;

  // Return from cache if fresh
  if (cache && Date.now() - cache.ts < CACHE_TTL) {
    return NextResponse.json(cache);
  }

  const [cvRes, arRes] = await Promise.all([
    supabase
      .from("codevalue")
      .select("cv_id, cs_id, cv_name, cv_order, cv_etc, cv_etc2")
      .order("cv_order"),
    supabase.from("acc_rel").select("*").eq("input_yn", "Y").order("acc_order"),
  ]);

  cache = {
    codeValues: cvRes.data || [],
    accRels: arRes.data || [],
    ts: Date.now(),
  };

  return NextResponse.json(cache);
}
