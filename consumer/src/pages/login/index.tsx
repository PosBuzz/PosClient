import { Button, Card, Form, Input } from "antd";
import TwoFactorCodeStep from "../../components/TwoFactorCodeStep";
import { useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import useDarkMode from "../../hooks/useDarkMode";
import { useAuthStore } from "../../stores/authStore";
import { useMessageStore } from "../../stores/messageStore";
import { setPageTitle } from "../../utils/setPageTitle";
import { getErrorMessage } from "../../utils/api-error";

export default function LoginPage() {
  const { isAuthenticated, login, verifyTwoFactor, resendTwoFactor } =
    useAuthStore();
  const location = useLocation();
  const navigate = useNavigate();
  const isDarkMode = useDarkMode();
  const { messageApi } = useMessageStore();

  const [loading, setLoading] = useState(false);
  // Set after the password step when the account uses two-step login
  const [challengeId, setChallengeId] = useState<string | null>(null);

  const goHome = () => {
    messageApi?.success("Login successful");
    const from = (location.state as { from?: Location })?.from?.pathname || "/";
    navigate(from);
  };

  // Form submission handler
  const handleSubmit = async (values: { email: string; password: string }) => {
    setLoading(true);
    try {
      const challenge = await login(values.email, values.password);
      if (challenge) {
        setChallengeId(challenge.challengeId);
        return;
      }
      goHome();
    } catch (err) {
      messageApi?.error(getErrorMessage(err, "Login failed"));
    } finally {
      setLoading(false);
    }
  };

  // Redirect if the user is already authenticated
  if (isAuthenticated) {
    return <Navigate to="/" />;
  }

  return (
    <div
      className={`flex justify-center items-center min-h-screen ${
        isDarkMode ? "bg-[#000]" : "bg-gray-100"
      }`}
    >
      {setPageTitle("PosBuzz | Login")}
      <Card className="w-full sm:w-96 p-6 shadow-lg">
        <h2 className="text-center text-2xl font-semibold mb-6">
          {challengeId ? "Enter your code" : "Login"}
        </h2>

        {challengeId ? (
          <TwoFactorCodeStep
            onVerify={async (code) => {
              await verifyTwoFactor(challengeId, code);
              goHome();
            }}
            onResend={() => resendTwoFactor(challengeId)}
            onBack={() => setChallengeId(null)}
          />
        ) : (
          <Form
            onFinish={handleSubmit}
            layout="vertical"
            initialValues={{ email: "", password: "" }}
          >
            <Form.Item
              label="Email"
              name="email"
              rules={[
                { required: true, message: "Please input your email!" },
                { type: "email", message: "Please enter a valid email!" },
              ]}
            >
              <Input
                type="email"
                placeholder="Enter your email"
                className="border-2 rounded-md p-2"
              />
            </Form.Item>

            <Form.Item
              label="Password"
              name="password"
              rules={[
                { required: true, message: "Please input your password!" },
              ]}
            >
              <Input.Password
                placeholder="Enter your password"
                className="border-2 rounded-md p-2"
              />
            </Form.Item>

            <Form.Item>
              <Button type="primary" htmlType="submit" block loading={loading}>
                Login
              </Button>
            </Form.Item>
          </Form>
        )}
      </Card>
    </div>
  );
}
