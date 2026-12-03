import { CustomerWorkspaceProvider } from '../../components/customer-workspace-provider';

export default function CustomerWorkspaceLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return <CustomerWorkspaceProvider>{children}</CustomerWorkspaceProvider>;
}
