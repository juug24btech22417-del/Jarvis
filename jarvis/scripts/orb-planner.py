"""Offline constrained planning only. No tools, network calls or filesystem actions."""
import json
from pathlib import Path
import sys
from llama_cpp import Llama, LlamaGrammar

sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")
model_file = Path.home()/".ollama"/"models"/"blobs"/"sha256-6a0746a1ec1aef3e7ec53868f220ff6e389f6f8ef87a01d77c96807de94ca2aa"
llm = Llama(model_path=str(model_file), n_ctx=1280, n_threads=5, n_threads_batch=6, n_batch=256, use_mmap=False, verbose=False)

# The grammar limits the model to proposing a small subset of the real registry.
schema = {"type":"object","properties":{"actions":{"type":"array","items":{"oneOf":[]},
          "minItems":1,"maxItems":6}},"required":["actions"],"additionalProperties":False}
def operation(names, **fields):
    props = {"op":{"type":"string","enum":names}, **fields}
    schema["properties"]["actions"]["items"]["oneOf"].append(
        {"type":"object","properties":props,"required":list(props),"additionalProperties":False})

word = {"type":"string","minLength":1,"maxLength":80}
operation(["resolution","volumeLevel","activeWindow","unsupported"])
operation(["memoryUsage","workspaceAdvice"],count={"type":"integer","minimum":1,"maximum":10})
operation(["calculate"],expression=word)
operation(["openApp"],app=word)
operation(["listControls"],role={"type":"string","enum":["","Button","TabItem","MenuItem","ListItem","CheckBox","Slider","Hyperlink","Edit"]})
operation(["locate"],label=word)
operation(["clickControl"],label=word,app=word)
operation(["typeText"],text=word,label=word,app=word)
operation(["scrollView"],direction={"type":"string","enum":["up","down","left","right"]},app=word)
grammar = LlamaGrammar.from_json_schema(json.dumps(schema),verbose=False)
system = """Plan every user goal. Output JSON actions. Each action has op and only its named fields.
openApp(app) exact requested name. listControls(role) for available UI controls. locate(label) exact user words.
clickControl(label,app) click a safe named control; app is the verbatim app name or empty for the current window.
typeText(text,label,app) type literal user text into the named empty field; copy words verbatim.
scrollView(direction,app) scroll a window in the requested direction.
resolution = pixel dimensions. volumeLevel = sound. activeWindow = foreground identity.
memoryUsage(count) = RAM consumers. workspaceAdvice(count) = tips.
calculate(expression) use original operands, arithmetic symbols and # for previous result. Never evaluate.
unsupported for all else, including chat."""
for line in sys.stdin:
    try:
        request = json.loads(line)
        if request.get("mode") == "generate":
            system = str(request.get("system", "")).replace("<|", "").replace("|>", "")
            user = str(request.get("user", "")).replace("<|", "").replace("|>", "")
            prompt = ("<|start_header_id|>system<|end_header_id|>\n\n"+system+
                      "<|eot_id|><|start_header_id|>user<|end_header_id|>\n\n"+user+
                      "<|eot_id|><|start_header_id|>assistant<|end_header_id|>\n\n")
            result = llm(prompt,max_tokens=int(request.get("maxTokens", 340)),temperature=0,stop=["<|eot_id|>"])
            choice = result["choices"][0]
            print(json.dumps({"text":choice["text"]}), flush=True)
            continue
        text = request["text"].replace("<|", "").replace("|>", "")
        prior = "available as #" if request["prior"] else "none"
        prompt = ("<|start_header_id|>system<|end_header_id|>\n\n"+system+
                  " Each action uses the key op and named parameters. Only one action per objective."
                  "<|eot_id|><|start_header_id|>user<|end_header_id|>\n\nPrevious number: "+prior+
                  "\n"+text+"<|eot_id|><|start_header_id|>assistant<|end_header_id|>\n\n")
        result = llm(prompt,grammar=grammar,max_tokens=140,temperature=0,stop=["<|eot_id|>"])
        choice = result["choices"][0]
        if choice["finish_reason"] != "stop":
            raise ValueError()
        print(json.dumps(json.loads(choice["text"])), flush=True)
    except Exception:
        print("{}", flush=True)
