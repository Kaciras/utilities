import type { Profiler } from "node:inspector";
import type { Request, Route } from "@playwright/test";
import { expect, test as base } from "@playwright/test";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import * as importParser from "es-module-lexer";
import libCoverage from "istanbul-lib-coverage";
import libReport from "istanbul-lib-report";
import reports from "istanbul-reports";
import v8toIstanbul from "v8-to-istanbul";

export { expect };

await importParser.init();

const baseURL = "http://localhost/";

// noinspection HtmlRequiredLangAttribute,HtmlRequiredTitleElement
const BlankHTML = {
	contentType: "text/html",
	body: "<html><head></head><body></body></html>",
};

interface TransformOutput {
	source: string;
	output: string;
}

const transformed = new Map<string, TransformOutput>();

function loadIndexAndModule(route: Route, request: Request) {
	const url = request.url();
	if (url === baseURL) {
		return route.fulfill(BlankHTML);
	}

	let output = transformed.get(url);
	if (output === undefined) {
		let path = url.slice(baseURL.length);
		path = decodeURIComponent(path);
		path = path.replace(/\.js$/, ".ts");

		output = compile(path);
		transformed.set(url, output);
	}

	return route.fulfill({
		body: output.output,
		contentType: "text/javascript",
	});
}

function compile(path: string): TransformOutput {
	const source = readFileSync(path, "utf8");
	let code = source;

	/*
	 * Remove 3rd party imports (include Node builtin module), as
	 * they require more complex processing.
	 *
	 * It safety because this project promises no dependencies.
	 *
	 * Import statements are replaced with comments of the same length
	 * to avoid modify character offsets.
	 */
	const [imports] = importParser.parse(code, path);
	for (const { specifier, importStart, importEnd } of imports) {
		if (specifier!.charCodeAt(0) !== 46 /* . */) {
			const c = `/${"*".repeat(importEnd - importStart - 2)}/`;
			code = code.slice(0, importStart) + c + code.slice(importEnd);
		}
	}

	// Node Strip-TS inlines the sourcemap to the output.
	return { source, output: stripTypeScriptTypes(code), };
}

let coverages: Profiler.ScriptCoverage[];

async function reportCoverage() {
	console.info("\nCollecting test coverage...");
	const coverageMap = libCoverage.createCoverageMap();

	for (const coverage of coverages) {
		const e = transformed.get(coverage.url)!;
		const converter = v8toIstanbul(".", 0, e);
		await converter.load();
		converter.applyCoverage(coverage.functions);
		coverageMap.merge(converter.toIstanbul());
	}

	const context = libReport.createContext({
		coverageMap,
		dir: "playwright-report",
	});

	reports.create("lcov").execute(context);
}

export const test = base.extend({
	page: async ({ page, browser }, use) => {
		// 从 Playwright 1.54-1.56 某版开始不能拦完整的 URL 了？
		await page.route("**/*", loadIndexAndModule);
		await page.goto(baseURL);

		// Coverage APIs are only supported on Chromium-based browsers.
		if (browser.browserType().name() !== "chromium") {
			return use(page);
		}

		// Schedule `reportCoverage` once on test end.
		if (!coverages) {
			coverages = [];
			browser.on("disconnected", reportCoverage);
		}

		await page.coverage.startJSCoverage();
		await use(page);
		coverages.push(...await page.coverage.stopJSCoverage());
	},
});
