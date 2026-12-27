import consumers from "node:stream/consumers";
import * as http from "node:http";
import { EventEmitter } from "node:events";
import { describe, expect, it, jest } from "@jest/globals";
import { Stubs } from "./global.ts";
import {
	type Communicate,
	createClient,
	createServer,
	probeClient,
	probeServer,
	type Respond,
	serve,
	transfer,
} from "../src/rpc.ts";

function createTestRPC<T>(controller: T) {
	let respond: Respond;

	function respondLazyInit(message: any, ts: Transferable[]) {
		respond(message, ts);
	}

	const serve = createServer(controller, respondLazyInit);
	return createClient<T>(serve, c => respond = c);
}

function alice() {
	return "Hi I am alice";
}

function bob(name: string) {
	return `Hello ${name}`;
}

it("demo - duplex MessageChannel", async () => {
	const { port1, port2 } = new MessageChannel();

	const clientA = probeClient(port1);
	probeServer({ alice }, port1);

	const clientB = probeClient(port2);
	probeServer({ bob }, port2);

	expect(await clientB.alice()).toBe("Hi I am alice");
	expect(await clientA.bob("world")).toBe("Hello world");

	port1.close();
});

it("demo - HTTP", async () => {
	const functions = {
		hello: (name: string) => `Hello ${name}!`,
	};

	await using server = http.createServer((req, res) => {
		consumers.json(req)
			.then((msg: any) => serve(functions, msg))
			.then(d => res.end(JSON.stringify(d[0])));
	});

	server.listen(9789);

	// ↑ server side. =================== client side ↓.

	const client = createClient(async message => {
		const response = await fetch("http://localhost:9789", {
			method: "POST",
			body: JSON.stringify(message),
		});
		if (response.ok) {
			return response.json();
		} else {
			throw new Error("fetch failed: " + response.status);
		}
	});

	expect(await client.hello("world")).toBe("Hello world!");
});

it("should transfer object to server", async () => {
	const request = jest.fn<Communicate>(async () => ({ v: 11 }));
	const client = createClient(request);

	const arg0 = new Uint8Array([1, 2]);
	const arg1 = new Uint8Array([3]);
	await client.foobar(
		transfer(arg0, [arg0.buffer]),
		transfer(arg1, [arg1.buffer]),
	);

	const [message, transfers] = request.mock.calls[0];
	expect(message).toStrictEqual({
		p: ["foobar"],
		a: [arg0, arg1],
	});
	expect(transfers).toStrictEqual([arg0.buffer, arg1.buffer]);
});

it("should transfer object to client", async () => {
	const arg0 = new Uint8Array([1, 2]);

	const foobar = () => transfer(arg0, [arg0.buffer]);
	const msg = { p: ["foobar"], a: [] };

	const [message, transfers] = await serve({ foobar }, msg);

	expect(message).toStrictEqual({ r: undefined, v: arg0 });
	expect(transfers).toStrictEqual([arg0.buffer]);
});

it("should have no conflict between request & response message", async () => {
	const emitter = new EventEmitter();
	const post = emitter.emit.bind(emitter, "message");
	const hello = jest.fn((..._: unknown[]) => "world");

	const client = createClient(post, callback => {
		emitter.on("message", callback);
	});
	emitter.on("message", createServer({ hello }, post));

	expect(await client.hello("foobar")).toBe("world");
	expect(hello).toHaveBeenCalledTimes(1);
	expect(hello).toHaveBeenCalledWith("foobar");
});

it("should fail if function not found", () => {
	const client = createTestRPC({});
	// @ts-expect-error
	return expect(client.hello("world")).rejects.toThrow(TypeError);
});

it("should forward errors", () => {
	const client = createTestRPC({
		hello() {
			throw Stubs.error;
		},
	});
	return expect(client.hello())
		.rejects
		.toThrow(Stubs.error);
});

it("should forward rejections", () => {
	const client = createTestRPC({
		hello() {
			return Promise.reject(Stubs.error);
		},
	});
	return expect(client.hello()).rejects.toThrow(Stubs.error);
});

it("should throw if respond failed", () => {
	const respond = jest.fn<any>().mockRejectedValue(Stubs.error);

	const serve = createServer({}, respond);
	return expect(serve({ p: [0], a: [] })).rejects.toThrow(Stubs.error);
});

it("should support array index", () => {
	const client = createTestRPC([null, () => "hello"] as const);
	return expect(client[1]()).resolves.toBe("hello");
});

it("should support nested objects", () => {
	const client = createTestRPC({
		foo: { bar: [() => "hello"] },
	});
	return expect(client.foo.bar[0]()).resolves.toBe("hello");
});

describe("One-direction messaging", () => {
	it("should works", async () => {
		const hello = jest.fn();
		const server = createServer({ hello });
		const client = createClient(server);

		await client.hello(11);
		expect(hello).toHaveBeenCalledTimes(1);
		expect(hello).toHaveBeenCalledWith(11);
	});

	it("should not care whatever method exists", () => {
		const server = createServer({});
		const client = createClient(server);
		return expect(client.hello()).resolves.toBeUndefined();
	});

	it("should not care of remote errors", () => {
		const server = createServer({
			hello() {throw new Error();},
		});
		const client = createClient(server);
		return expect(client.hello()).resolves.toBeUndefined();
	});

	it("should not care of remote result", () => {
		const server = createServer({
			hello: () => 11,
		});
		const client = createClient(server);
		return expect(client.hello()).resolves.toBeUndefined();
	});
});

describe("probeClient & probeServer", () => {
	it("should throw error if no send method found", () => {
		expect(() => probeClient({})).toThrow(new TypeError("Can't find send method"));
	});

	it("should throw error if no listen method found", () => {
		expect(() => probeClient({ send() {} })).toThrow(new TypeError("Can't find response listener"));
	});

	it("should work with EventEmitter",async () => {
		const emitter = new EventEmitter();

		const client = probeClient(emitter);
		probeServer({ alice }, emitter);
		const response = await client.alice();

		expect(response).toBe("Hi I am alice");
	});

	it("should work with single EventTarget", async () => {
		const emitter = new EventTarget();
		const counter = jest.fn();
		emitter.addEventListener("message", counter);

		const client = probeClient(emitter);
		probeServer({ alice }, emitter);
		const response = await client.alice();

		expect(response).toBe("Hi I am alice");
		expect(counter).toHaveBeenCalledTimes(2);
	});

	it("should run in one-way mode if sender of the server is false", async () => {
		const emitter = new EventTarget();
		const counter = jest.fn();
		emitter.addEventListener("message", counter);

		const client = probeClient(emitter, false);
		probeServer({ alice }, emitter, false);

		await client.alice();

		expect(counter).toHaveBeenCalledTimes(1);
	});

	it("should run in one-way mode if receiver of the client is false", () => {
		const emitter = new EventTarget();
		const client = probeClient(emitter, false);
		probeServer({ alice }, emitter);

		return expect(client.alice()).resolves.toBeUndefined();
	});
});
