// Node-API only owns the handle and UTF-8 buffers. Protocol decisions, ticket
// lifetimes and message creation belong to the shared MaiChat C++ library.
#include <node_api.h>
#include <memory>
#include <string>
#include "MaiIM.h"

namespace {
using Client = std::unique_ptr<MaiIMClient, decltype(&maiim_destroy)>;
constexpr napi_type_tag kTag = {0x7585ab84def34739ULL, 0xa6ccc68036547325ULL};

napi_value Fail(napi_env env) {
  napi_throw_error(env, nullptr, "Invalid MaiIM call or closed client");
  return nullptr;
}

bool Read(napi_env env, napi_value value, std::string* text) {
  size_t size = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &size) != napi_ok ||
      size == 0 || size > 2 * 1024 * 1024) return false;
  text->resize(size + 1);
  if (napi_get_value_string_utf8(env, value, text->data(), text->size(), &size) != napi_ok)
    return false;
  text->resize(size);
  return text->find('\0') == std::string::npos;
}

void Finalize(napi_env, void* data, void*) { delete static_cast<Client*>(data); }

napi_value Create(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg, handle;
  std::string config;
  if (napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr) != napi_ok ||
      argc != 1 || !Read(env, arg, &config)) return Fail(env);
  auto client = std::make_unique<Client>(maiim_create(config.c_str()), maiim_destroy);
  if (!*client || napi_create_object(env, &handle) != napi_ok ||
      napi_type_tag_object(env, handle, &kTag) != napi_ok ||
      napi_wrap(env, handle, client.get(), Finalize, nullptr, nullptr) != napi_ok) return Fail(env);
  client.release();
  return handle;
}

Client* Unwrap(napi_env env, napi_value handle) {
  bool matches = false;
  void* data = nullptr;
  if (napi_check_object_type_tag(env, handle, &kTag, &matches) != napi_ok || !matches ||
      napi_unwrap(env, handle, &data) != napi_ok) return nullptr;
  return static_cast<Client*>(data);
}

napi_value Call(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2], result;
  std::string request;
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok ||
      argc != 2 || !Read(env, args[1], &request)) return Fail(env);
  auto* client = Unwrap(env, args[0]);
  if (!client || !*client) return Fail(env);
  std::unique_ptr<char, decltype(&maiim_free)> reply(
      maiim_call(client->get(), request.c_str()), maiim_free);
  if (!reply || napi_create_string_utf8(env, reply.get(), NAPI_AUTO_LENGTH, &result) != napi_ok)
    return Fail(env);
  return result;
}

napi_value Close(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg, result;
  if (napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr) != napi_ok || argc != 1)
    return Fail(env);
  auto* client = Unwrap(env, arg);
  if (!client) return Fail(env);
  // Keep the empty wrapper until GC so a second close cannot double-free.
  client->reset();
  napi_get_undefined(env, &result);
  return result;
}

napi_value Init(napi_env env, napi_value exports) {
  const napi_property_descriptor functions[] = {
    {"create", nullptr, Create, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"call", nullptr, Call, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"close", nullptr, Close, nullptr, nullptr, nullptr, napi_default, nullptr}
  };
  if (napi_define_properties(env, exports, 3, functions) != napi_ok) return Fail(env);
  return exports;
}
}  // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
