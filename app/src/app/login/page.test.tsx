import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const signInWithPassword = vi.fn();
const signUp = vi.fn();
vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowser: () => ({ auth: { signInWithPassword, signUp } }),
}));

import LoginPage from "./page";

/** 길이 n 의 테스트용 입력값(비밀번호 리터럴을 커밋하지 않도록 런타임 생성). */
const sample = (n: number) => "x".repeat(n - 1) + "1";

function fill(email: string, password: string) {
  fireEvent.change(screen.getByLabelText("이메일 (사용자 ID)"), { target: { value: email } });
  fireEvent.change(screen.getByLabelText("비밀번호"), { target: { value: password } });
}

describe("LoginPage 비밀번호 정책", () => {
  beforeEach(() => {
    // 실행 환경의 NEXT_PUBLIC_SIGNUP_DISABLED 와 무관하게 가입 노출 상태로 고정
    vi.stubEnv("NEXT_PUBLIC_SIGNUP_DISABLED", "");
    signInWithPassword.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    signUp.mockResolvedValue({ data: { user: { id: "u2" } }, error: null });
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it("NEXT_PUBLIC_SIGNUP_DISABLED=true 이면 회원가입 토글을 숨긴다", () => {
    vi.stubEnv("NEXT_PUBLIC_SIGNUP_DISABLED", "true");
    render(<LoginPage />);
    expect(screen.queryByText("계정이 없으신가요? 회원가입")).toBeNull();
    expect(screen.getByRole("button", { name: "로그인" })).toBeInTheDocument();
  });

  it("로그인은 정책 이전의 짧은(4자) 비밀번호도 그대로 시도한다", async () => {
    render(<LoginPage />);
    const legacy = sample(4);
    fill("old@example.com", legacy);
    fireEvent.submit(screen.getByRole("button", { name: "로그인" }).closest("form")!);
    await waitFor(() =>
      expect(signInWithPassword).toHaveBeenCalledWith({ email: "old@example.com", password: legacy })
    );
    expect(screen.getByLabelText("비밀번호")).not.toHaveAttribute("minlength");
  });

  it("회원가입은 8자 미만 비밀번호를 서버 호출 없이 거부한다", async () => {
    render(<LoginPage />);
    fireEvent.click(screen.getByText("계정이 없으신가요? 회원가입"));
    fill("new@example.com", sample(7));
    fireEvent.submit(screen.getByRole("button", { name: "회원가입" }).closest("form")!);
    expect(await screen.findByText(/최소 8자 이상/)).toBeInTheDocument();
    expect(signUp).not.toHaveBeenCalled();
    expect(screen.getByLabelText("비밀번호")).toHaveAttribute("minlength", "8");
  });

  it("회원가입은 8자 이상이면 진행한다", async () => {
    render(<LoginPage />);
    fireEvent.click(screen.getByText("계정이 없으신가요? 회원가입"));
    fill("new@example.com", sample(8));
    fireEvent.submit(screen.getByRole("button", { name: "회원가입" }).closest("form")!);
    await waitFor(() => expect(signUp).toHaveBeenCalled());
    expect(push).toHaveBeenCalledWith("/register-organ");
  });
});
