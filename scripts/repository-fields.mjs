const REPOSITORY = 'https://github.com/spinajs/main';

/**
 * Package fields that point at another repository. `npm publish --provenance` refuses a package whose
 * `repository.url` is not the GitHub repository the workflow runs in.
 */
export function repositoryProblems(pkg) {
  const problems = [];
  const url = `git+${REPOSITORY}.git`;
  const issues = `${REPOSITORY}/issues`;

  if (pkg.repository?.url !== url) problems.push(`repository.url is ${pkg.repository?.url}, expected ${url}`);
  if (pkg.bugs?.url !== issues) problems.push(`bugs.url is ${pkg.bugs?.url}, expected ${issues}`);
  if (!/^https:\/\/github\.com\/spinajs\/main[#/]/.test(pkg.homepage ?? '')) problems.push(`homepage is ${pkg.homepage}, expected ${REPOSITORY}#readme or a page under ${REPOSITORY}/`);
  return problems;
}
