import { dirname, resolve } from "node:path";
import { rmSync } from "node:fs";
import { isBuiltin } from "node:module";
import { rollup } from "rollup";
import { API, formatDiagnosticsWithColorAndContext, ModuleKind, ScriptTarget, } from "typescript/async";

	await using api = new API();

/**
 * Generate type declaration files. This function does not throw any error
 * if compilation failed, you should check the console for messages.
 *
 * Large file slow down the IDE, so we don't merge declarations.
 */
async function generateTypeDeclaration(...entries) {
	const { config, error } = await api.readConfigFile("tsconfig.json");
	if (error) {
		return console.error(formatDiagnosticsWithColorAndContext([error], api));
	}

	const { options, errors } = await api.parseJsonConfigFileContent(
		{ compilerOptions: config.compilerOptions, files: entries },
		{ configDirectory: "." },
	);

	await using program = await api.createProgram(entries, options, {
		configFileParsingDiagnostics: errors,
	});

	const { diagnostics } = await program.emit();
	if (diagnostics.length > 0) {
		console.error(formatDiagnosticsWithColorAndContext(diagnostics, program));
	}
}

const tsTransform = {
	name: "typescript-v7-transform",

	resolveId(id, importer) {
		if (id.startsWith("\0")) {
			return null;
		}
		return importer
			? resolve(dirname(importer), id)
			: resolve(id);
	},

	async transform(code, id) {
		const result = await api.transpileModule(code, {
			fileName: id,
			compilerOptions: {
				removeComments: true,
				module: ModuleKind.ESNext,
				target: ScriptTarget.ESNext,
			},
		});
		return {
			code: result.outputText,
			map: result.sourceMapText,
		};
	},
};

async function bundle(...input) {
	await using build = await rollup({
		input,
		treeshake: "smallest",
		external: isBuiltin,
		plugins: [tsTransform],
	});

	await build.write({
		minifyInternalExports: false,
		dir: "lib",
		chunkFileNames: "[name].js",
	});

	console.info(`Generated bundle of ${input.length} entries`);
}

if (import.meta.main) {
	rmSync("lib", { recursive: true, force: true });

	await Promise.all([
		bundle("src/node.ts", "src/browser.ts"),
		generateTypeDeclaration("src/node.ts", "src/browser.ts"),
	]);
}
