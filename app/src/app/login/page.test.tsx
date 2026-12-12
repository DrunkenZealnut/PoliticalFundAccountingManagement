import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const appLogin = vi.fn();
vi.mock("@/lib/app-auth/client", () => ({ appLogin: (pw: string) => appLogin(pw) }));

import LoginPage from "./page";

function submit(password: string) {
  fireEvent.change(screen.getByLabelText("비밀번호"), { target: { value: password } });
  fireEvent.submit(screen.getByRole("button", { name: "로그인" }).closest("form")!);
}

describe("LoginPage 앱 비밀번호 잠금", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("이메일 입력·회원가입 없이 비밀번호 하나만 받는다", () => {
    render(<LoginPage />);
    expect(screen.queryByLabelText(/이메일/)).toBeNull();
    expect(screen.queryByText(/회원가입/)).toBeNull();
  });

  it("비밀번호가 맞으면 홈으로 보낸다", async () => {
    appLogin.mockResolvedValue({ id: "owner" });
    render(<LoginPage />);
    submit("pw-ok");
    await waitFor(() => expect(push).toHaveBeenCalledWith("/"));
    expect(appLogin).toHaveBeenCalledWith("pw-ok");
  });

  it("틀리면 오류를 보이고 이동하지 않는다", async () => {
    appLogin.mockRejectedValue(new Error("비밀번호가 올바르지 않습니다"));
    render(<LoginPage />);
    submit("pw-bad");
    expect(await screen.findByText("비밀번호가 올바르지 않습니다")).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });
});
