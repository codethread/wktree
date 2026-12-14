class Wktree < Formula
  desc "Deterministic git worktree manager"
  homepage "https://github.com/codethread/wktree"
  url "https://github.com/codethread/wktree/archive/refs/tags/v0.12.0.tar.gz"
  sha256 "6bfbd226da4ed0c9cc0fb9f9754874a780280f5b7b5943e6da83f81001ebe346"

  depends_on "bun" => :build
  depends_on "git"

  def install
    system "bun", "install", "--frozen-lockfile", "--ignore-scripts"
    system "bun", "build", "bin/wktree.ts", "--compile", "--outfile", "dist/wktree"
    bin.install "dist/wktree"
  end

  test do
    assert_equal "#{version}\n", shell_output("#{bin}/wktree --version")
    assert_match "Usage: wktree", shell_output("#{bin}/wktree --help 2>&1")
  end
end
