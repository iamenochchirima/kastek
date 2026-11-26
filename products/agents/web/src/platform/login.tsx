import { AlertTriangle, ArrowLeft, ArrowRight } from "lucide-react";
import { HugeiconsIcon } from "@hugeicons/react";
import { Robot01Icon } from "@hugeicons/core-free-icons";
import { Link, useSearchParams } from "react-router-dom";
import "./auth.css";

const authErrors: Record<string, string> = {
  expired: "Your sign-in attempt expired. Try again.",
  verification: "Verify your email before continuing.",
  unavailable: "Sign-in is temporarily unavailable. Try again shortly.",
  failed: "Sign-in was cancelled or could not finish. Try again.",
};

function AuthLegal() {
  return <p className="authLegal">
    By continuing you agree to the{" "}
    <a href="https://kasitek.co.za/terms">Terms</a> and{" "}
    <a href="https://kasitek.co.za/privacy-policy">Privacy Policy</a>.
  </p>;
}

export function Login({ signup = false }: { signup?: boolean }) {
  const [parameters] = useSearchParams();
  const returnTo = parameters.get("returnTo") ?? "/app";
  const query = new URLSearchParams({ returnTo }).toString();

  return (
    <div className="authPage">
      <main className="authMain">
        <div className="authCard">
          <span className="authLogoMark" aria-hidden="true"><HugeiconsIcon icon={Robot01Icon} size={20} strokeWidth={1.8} /></span>
          <h1 className="authCardTitle">{signup ? "Create your account." : "Welcome back."}</h1>
          <p className="authCardDescription">
            {signup ? "Create your KasiTek account." : "Sign in to your agent workspace."}
          </p>

          <a className="authPrimary" href={`/api/auth/${signup ? "signup" : "login"}?${query}`}>
            {signup ? "Continue to create account" : "Continue to sign in"}
            <ArrowRight size={17} aria-hidden="true" />
          </a>

          <p className="authSecondary">
            {signup ? "Already have an account? " : "New to KasiTek? "}
            <Link to={`${signup ? "/login" : "/signup"}?${query}`}>
              {signup ? "Sign in" : "Create an account"}
            </Link>
          </p>
        </div>
        <AuthLegal />
      </main>
    </div>
  );
}

export function AuthError() {
  const [parameters] = useSearchParams();
  const message = authErrors[parameters.get("code") ?? parameters.get("error") ?? ""]
    ?? "We could not sign you in. Please try again.";

  return (
    <div className="authPage">
      <main className="authMain">
        <div className="authCard">
          <span className="authErrorIcon"><AlertTriangle size={19} aria-hidden="true" /></span>
          <h1 className="authCardTitle authErrorTitle">Unable to sign in.</h1>
          <p className="authCardDescription" role="alert">{message}</p>
          <Link className="authPrimary authErrorAction" to="/login">
            <ArrowLeft size={17} aria-hidden="true" />
            Try again
          </Link>
        </div>
        <AuthLegal />
      </main>
    </div>
  );
}

export function Signup() { return <Login signup />; }
