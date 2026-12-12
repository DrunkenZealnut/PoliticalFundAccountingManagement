import { NextRequest, NextResponse } from "next/server";
import { XMLParser } from "fast-xml-parser";
import { requireUser } from "@/lib/api/require-org-membership";

const EPOST_URL =
  "http://openapi.epost.go.kr/postal/retrieveNewAdressAreaCdService/retrieveNewAdressAreaCdService/getNewAddressListAreaCd";

const MAX_PAGE = 100000;
const MAX_COUNT_PER_PAGE = 50;

/**
 * 페이지 값은 숫자만 받는다 — 그대로 외부 주소 API 의 URL 에 붙으므로 다른 글자가 섞이면
 * 받는 쪽에서 별도의 쿼리 항목으로 읽힐 수 있다. 없으면 기본값, 형식·범위가 틀리면 null.
 */
function parsePageParam(raw: string | null, fallback: number, max: number): number | null {
  if (raw === null || raw === "") return fallback;
  if (!/^\d{1,6}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= max ? n : null;
}

export async function GET(request: NextRequest) {
  // 인가: 로그인 사용자만(외부 우편번호 API 사용량을 비로그인 요청이 쓰지 못하게).
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const keyword = request.nextUrl.searchParams.get("keyword");
  const currentPage = parsePageParam(request.nextUrl.searchParams.get("currentPage"), 1, MAX_PAGE);
  const countPerPage = parsePageParam(
    request.nextUrl.searchParams.get("countPerPage"),
    10,
    MAX_COUNT_PER_PAGE,
  );

  if (!keyword || keyword.length < 2) {
    return NextResponse.json(
      { error: "검색어를 2자 이상 입력하세요" },
      { status: 400 }
    );
  }

  if (currentPage === null || countPerPage === null) {
    return NextResponse.json(
      { error: "페이지 값이 올바르지 않습니다" },
      { status: 400 }
    );
  }

  const apiKey = process.env.EPOST_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "우편번호 API가 설정되지 않았습니다" },
      { status: 500 }
    );
  }

  const url =
    `${EPOST_URL}?serviceKey=${apiKey}` +
    `&searchSe=road` +
    `&srchwrd=${encodeURIComponent(keyword)}` +
    `&countPerPage=${countPerPage}` +
    `&currentPage=${currentPage}`;

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    const xml = await response.text();

    const parser = new XMLParser({ numberParseOptions: { leadingZeros: false, hex: false } });
    const json = parser.parse(xml);

    const body = json?.NewAddressListResponse;
    const header = body?.cmmMsgHeader;

    if (header?.successYN === "N") {
      return NextResponse.json({
        totalCount: 0,
        currentPage,
        addresses: [],
        message: header?.errMsg || "검색 결과가 없습니다",
      });
    }

    const totalCount = header?.totalCount || 0;
    const items = body?.newAddressListAreaCd;
    const list = !items ? [] : Array.isArray(items) ? items : [items];

    return NextResponse.json({
      totalCount,
      currentPage,
      addresses: list.map((item: Record<string, string>) => ({
        zipNo: item.zipNo,
        lnmAdres: item.lnmAdres,
        rnAdres: item.rnAdres,
      })),
    });
  } catch (err) {
    return NextResponse.json(
      { error: `우편번호 검색 실패: ${err instanceof Error ? err.message : "unknown"}` },
      { status: 500 }
    );
  }
}
